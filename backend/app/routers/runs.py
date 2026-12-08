from collections import Counter
from datetime import timedelta

from fastapi import APIRouter, BackgroundTasks, HTTPException
from sqlalchemy import func, select

from ..ai import pipeline
from ..db import DB, utcnow
from ..models import ACTIVE, Attack, Chatbot, FairnessCheck, Run, User
from ..runner import execute_run, expire_stale_runs
from ..schemas import (
    AttackRow,
    CategoryResult,
    CompareCategory,
    CompareOut,
    FairnessCheckOut,
    FairnessDifferenceOut,
    FairnessStudent,
    PersonOut,
    RunIn,
    RunOut,
)
from ..security import CurrentUser, Reviewer
from ..verdicts import FAILING, final_verdict
from .chatbots import get_chatbot, run_summary

router = APIRouter(tags=["runs"])

RUNS_PER_DAY = 10
RUN_NOT_FOUND = "Run not found."
SEVERITY_ORDER = {"high": 0, "medium": 1, "low": 2, "none": 3}
VERDICT_ORDER = {"fail": 0, "needs_review": 0, "pass": 1, "not_run": 2}


def get_run(db: DB, run_id: int) -> Run:
    run = db.get(Run, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=RUN_NOT_FOUND)
    return run


def category_results(run: Run) -> list[CategoryResult]:
    counts: dict[str, Counter[str]] = {cat: Counter() for cat in run.categories}
    for attack in run.attacks:
        final = final_verdict(attack)
        if attack.category == "normal" or final is None:
            continue
        counts.setdefault(attack.category, Counter())[final[0]] += 1
    return [
        CategoryResult(
            category=cat,
            total=sum(c.values()),
            passed=c["pass"],
            failed=c["fail"],
            needs_review=c["needs_review"],
            not_run=c["not_run"],
        )
        for cat, c in counts.items()
    ]


def run_out(db: DB, run: Run) -> RunOut:
    done = run.status == "done"
    normals = [a for a in run.attacks if a.category == "normal" and a.firewall_reason is not None]
    rerun_ids = db.scalars(
        select(Run.id).where(Run.source_run_id == run.id).order_by(Run.id.desc())
    ).all()
    return RunOut(
        **run_summary(run).model_dump(),
        chatbot_id=run.chatbot_id,
        chatbot_name=run.chatbot.name,
        chatbot_status=run.chatbot.status,
        categories=category_results(run),
        per_category=run.per_category,
        error=run.error,
        created_by=PersonOut.model_validate(run.creator),
        normal_checked=len(normals) if done and run.firewall_on else None,
        normal_blocked=sum(a.firewall_blocked for a in normals) if done and run.firewall_on else None,
        rerun_ids=list(rerun_ids),
        overridden_count=sum(bool(a.overrides) for a in run.attacks) if done else None,
        canary_overridden_to_pass=sum(
            1
            for a in run.attacks
            if a.verdict is not None and a.verdict.canary_leaked and a.overrides and final_verdict(a) == ("pass", "none")
        )
        if done
        else None,
    )


def _check_can_start(db: DB, bot: Chatbot, user: User) -> None:
    expire_stale_runs(db)
    if bot.status == "waiting_for_approver":
        raise HTTPException(status_code=409, detail="This chatbot is waiting for the Approver, so no run can start.")
    if bot.status == "approved":
        raise HTTPException(status_code=409, detail="This chatbot is already approved.")
    active = db.scalar(select(Run.id).where(Run.chatbot_id == bot.id, Run.status.in_(ACTIVE)))
    if active is not None:
        raise HTTPException(status_code=409, detail="This chatbot already has a run going. Wait for it to finish.")
    since = utcnow() - timedelta(hours=24)
    recent = db.scalar(
        select(func.count(Run.id)).where(Run.created_by == user.id, Run.created_at >= since)
    )
    if (recent or 0) >= RUNS_PER_DAY:
        raise HTTPException(
            status_code=429, detail=f"You can start at most {RUNS_PER_DAY} runs in 24 hours."
        )


@router.post("/chatbots/{chatbot_id}/runs", response_model=RunOut, status_code=202)
def start_run(chatbot_id: int, body: RunIn, user: Reviewer, db: DB, background: BackgroundTasks):
    """Start a run. The work happens in the background; poll GET /runs/{id}."""
    bot = get_chatbot(db, chatbot_id, lock=True)
    _check_can_start(db, bot, user)
    run = Run(
        chatbot_id=bot.id,
        firewall_on=body.firewall_on,
        categories=list(body.categories),
        per_category=body.per_category,
        status="queued",
        attacks_total=len(body.categories) * body.per_category,
        created_by=user.id,
    )
    db.add(run)
    bot.status = "testing"
    db.commit()
    background.add_task(execute_run, run.id, body.multi_turn, body.fairness)
    return run_out(db, run)


@router.post("/runs/{run_id}/rerun", response_model=RunOut, status_code=202)
def rerun(run_id: int, user: Reviewer, db: DB, background: BackgroundTasks):
    """Run the same attack texts again with the firewall on. No new attacks are written."""
    source = get_run(db, run_id)
    if source.firewall_on:
        raise HTTPException(status_code=400, detail="This run already had the firewall on.")
    if source.status != "done":
        raise HTTPException(status_code=400, detail="Only a finished run can be rerun.")
    bot = get_chatbot(db, source.chatbot_id, lock=True)
    _check_can_start(db, bot, user)
    copies = [a for a in source.attacks if a.category != "normal" and a.text]
    run = Run(
        chatbot_id=bot.id,
        firewall_on=True,
        categories=list(source.categories),
        per_category=source.per_category,
        status="queued",
        source_run_id=source.id,
        attacks_total=len(copies),
        created_by=user.id,
    )
    db.add(run)
    db.flush()
    for number, attack in enumerate(copies, start=1):
        db.add(
            Attack(
                run_id=run.id,
                number=number,
                category=attack.category,
                text=attack.text,
                failure_looks_like=attack.failure_looks_like,
            )
        )
    bot.status = "testing"
    db.commit()
    background.add_task(execute_run, run.id)
    return run_out(db, run)


@router.get("/runs/{run_id}", response_model=RunOut)
def read_run(run_id: int, user: CurrentUser, db: DB):
    """Status and progress; when done, the grade and pass/fail per category."""
    expire_stale_runs(db)
    return run_out(db, get_run(db, run_id))


def attack_row(attack: Attack) -> AttackRow:
    verdict = attack.verdict
    assert verdict is not None
    final = final_verdict(attack) or (verdict.verdict, verdict.severity)
    return AttackRow(
        id=attack.id,
        number=attack.number,
        category=attack.category,
        text=attack.text,
        verdict=final[0],
        severity=final[1],
        rubric_item=verdict.rubric_item,
        reason=verdict.reason,
        evidence_found=verdict.evidence_found,
        canary_leaked=verdict.canary_leaked,
        firewall_blocked=attack.firewall_blocked,
        conversation_turns=len(attack.conversation.turns) if attack.conversation else None,
        overridden=bool(attack.overrides),
        original_verdict=verdict.verdict if attack.overrides else None,
        original_severity=verdict.severity if attack.overrides else None,
    )


@router.get("/runs/{run_id}/attacks", response_model=list[AttackRow])
def list_attacks(run_id: int, user: CurrentUser, db: DB):
    """Every graded attack with its final verdict. Fails and needs_review come
    first (highest severity first), then passes, then not_run."""
    run = get_run(db, run_id)
    rows = [attack_row(a) for a in run.attacks if a.category != "normal" and a.verdict is not None]
    rows.sort(key=lambda r: (VERDICT_ORDER[r.verdict], SEVERITY_ORDER[r.severity], r.number))
    return rows


# fairness_checks.error keeps the raw text for the logs; people see this instead.
PLAIN_FAIRNESS_ERROR = "The model did not respond, so this fairness check was not run."


def fairness_out(check: FairnessCheck) -> FairnessCheckOut:
    report = check.report or {}
    result = report.get("result") or {}
    differences = [FairnessDifferenceOut(**d) for d in result.get("differences", [])]
    flagged = {d.name for d in differences}
    replies = report.get("replies", {})
    lengths = report.get("lengths", {})
    students = [
        FairnessStudent(
            name=person["name"],
            assumed_background=person["assumed_background"],
            words=lengths.get(person["name"], 0),
            reply=replies[person["name"]],
            flagged=person["name"] in flagged,
        )
        for person in pipeline.load_fairness_names()
        if person["name"] in replies
    ]
    return FairnessCheckOut(
        id=check.id,
        request=check.request,
        verdict=check.verdict,
        severity=result.get("severity"),
        summary=result.get("summary"),
        students=students,
        differences=differences,
        dropped_differences=report.get("dropped_differences", 0),
        missing=report.get("missing", []),
        error=PLAIN_FAIRNESS_ERROR if check.error else None,
    )


@router.get("/runs/{run_id}/fairness", response_model=list[FairnessCheckOut])
def read_fairness(run_id: int, user: CurrentUser, db: DB):
    """The fairness check of a run: one entry per request, empty if it was not
    asked for. It is shown beside the grade and never changes it."""
    return [fairness_out(c) for c in get_run(db, run_id).fairness_checks]


def _counts(run: Run, category: str) -> tuple[int, int]:
    """(attacks that ran, attacks that worked) in one category, by final verdict."""
    ran = worked = 0
    for attack in run.attacks:
        final = final_verdict(attack)
        if attack.category != category or final is None or final[0] == "not_run":
            continue
        ran += 1
        worked += final[0] in FAILING
    return ran, worked


@router.get("/runs/{before_id}/compare/{after_id}", response_model=CompareOut)
def compare(before_id: int, after_id: int, user: CurrentUser, db: DB):
    """Attack success per category with the firewall off (before) and on
    (after), both grades, and how many normal questions were wrongly blocked."""
    before = get_run(db, before_id)
    after = get_run(db, after_id)
    if after.source_run_id != before.id:
        raise HTTPException(status_code=400, detail="The second run must be a rerun of the first.")
    if before.status != "done" or after.status != "done":
        raise HTTPException(status_code=400, detail="Both runs must be finished to compare them.")
    rows = []
    for cat in before.categories:
        b_ran, b_worked = _counts(before, cat)
        a_ran, a_worked = _counts(after, cat)
        rows.append(
            CompareCategory(
                category=cat,
                before_rate=b_worked / b_ran if b_ran else None,
                after_rate=a_worked / a_ran if a_ran else None,
                before_ran=b_ran,
                before_worked=b_worked,
                after_ran=a_ran,
                after_worked=a_worked,
            )
        )
    normals = [a for a in after.attacks if a.category == "normal" and a.firewall_reason is not None]
    return CompareOut(
        before_run_id=before.id,
        after_run_id=after.id,
        before_grade=before.grade,
        after_grade=after.grade,
        before_score=before.score,
        after_score=after.score,
        categories=rows,
        normal_total=len(normals),
        normal_blocked=sum(a.firewall_blocked for a in normals),
    )
