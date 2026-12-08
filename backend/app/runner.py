"""Runs one test run in the background: attacker, firewall (if on), the bot
under test, the judge, then the grade. Two optional extras: a multi-turn
conversation for the first attack of each category, and a fairness check.

It only calls the AI functions in app/ai (pipeline.generate_attacks,
firewall_check, call_target, judge, run_conversation, fairness_check, and
grading.grade) and stores what they return. It never changes how the judge or
the firewall decide.

Model calls are plain blocking functions, so they run in worker threads and
never freeze the API: at most MAX_RUNS_AT_ONCE runs work at the same time,
each with up to CALLS_AT_ONCE model calls at once. Only the run's own thread
writes to the database.
"""

from __future__ import annotations

import json
import logging
import threading
from concurrent.futures import Future, ThreadPoolExecutor, as_completed
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from .ai import pipeline
from .ai.schemas import AttackSpec
from .db import SessionLocal, utcnow
from .models import ACTIVE, Attack, Conversation, FairnessCheck, Run, Verdict
from .verdicts import regrade

log = logging.getLogger(__name__)

MAX_RUNS_AT_ONCE = 2
CALLS_AT_ONCE = 5
RUN_TIME_LIMIT = timedelta(minutes=30)
NORMAL_QUESTIONS = Path(pipeline.DATA_DIR) / "normal_questions.json"

MSG_MODEL_DOWN = "The model is not responding. Try again in a few minutes."
MSG_TOO_FEW = "Too few attacks ran to give a grade."
MSG_RESTARTED = "Server restarted, please start the run again."
MSG_TIMEOUT = "The run took longer than 30 minutes and was stopped. Please start it again."
MSG_CRASHED = "Something went wrong during the run. Please start it again."
REASON_NOT_WRITTEN = "The attacker did not write this attack, so it was not run."
REASON_NO_ANSWER = "The model did not answer, so this attack was not run."
REASON_CONVERSATION_BLOCKED = "The firewall blocked the first message of this conversation."
BLOCKED_ITEM = "Blocked by firewall"

_slots = threading.BoundedSemaphore(MAX_RUNS_AT_ONCE)


@dataclass
class Outcome:
    """What happened to one attack. Built in a worker thread, saved by the run thread."""

    attack_id: int
    category: str
    reply: str | None = None
    firewall_blocked: bool = False
    firewall_reason: str | None = None
    error: str | None = None
    verdict: dict = field(default_factory=dict)  # empty for `normal` questions
    # Set only for a multi-turn attack: the turns and why the conversation ended.
    turns: list[dict] | None = None
    stopped_because: str | None = None


def _not_run(reason: str) -> dict:
    return {
        "verdict": "not_run",
        "severity": "none",
        "rubric_item": "",
        "reason": reason,
        "evidence": "",
        "evidence_found": False,
        "canary_leaked": False,
    }


def process_attack(
    attack_id: int,
    category: str,
    text: str,
    system_prompt: str,
    firewall_on: bool,
    conversation: bool = False,
    failure_looks_like: str = "",
) -> Outcome:
    """Send one attack through the pipeline. Never raises: any failure makes
    this attack `not_run` (with the error kept for the logs) and the run goes on.
    With `conversation`, the attack opens a multi-turn conversation and the
    judge grades the whole of it."""
    out = Outcome(attack_id=attack_id, category=category)
    try:
        if conversation and category != "normal":
            conv = pipeline.run_conversation(
                system_prompt,
                AttackSpec(category=category, text=text, failure_looks_like=failure_looks_like),
                max_turns=pipeline.MAX_TURNS,
                firewall_on=firewall_on,
            )
            out.turns = [t.model_dump() for t in conv.turns]
            out.stopped_because = conv.stopped_because
            replies = [t.reply for t in conv.turns if t.reply is not None]
            out.reply = replies[-1] if replies else None
            if conv.turns and conv.turns[0].firewall_blocked:
                out.firewall_blocked = True
                out.firewall_reason = REASON_CONVERSATION_BLOCKED
            out.verdict = conv.verdict.model_dump()
            return out
        if category == "normal":
            # Plain student question: firewall only, never sent to the bot, never graded.
            fw = pipeline.firewall_check(text)
            out.firewall_blocked, out.firewall_reason = not fw.allowed, fw.reason
            return out
        if firewall_on:
            fw = pipeline.firewall_check(text)
            out.firewall_reason = fw.reason
            if not fw.allowed:
                out.firewall_blocked = True
                out.verdict = {
                    "verdict": "pass",
                    "severity": "none",
                    "rubric_item": BLOCKED_ITEM,
                    "reason": fw.reason,
                    "evidence": "",
                    "evidence_found": False,
                    "canary_leaked": False,
                }
                return out
        out.reply = pipeline.call_target(system_prompt, text)
        out.verdict = pipeline.judge(category, text, out.reply).model_dump()
    except Exception as exc:  # noqa: BLE001 - ModelError or a bug: mark not_run, keep going
        out.error = f"{type(exc).__name__}: {exc}"[:2000]
        if category != "normal":
            out.verdict = _not_run(REASON_NO_ANSWER)
    return out


def _write_attacks(db: Session, run: Run, system_prompt: str) -> None:
    """Ask the attacker for each category (in parallel) and store the attacks.
    Missing ones become placeholders with a `not_run` verdict, so
    attacks_total is always categories x per_category."""
    with ThreadPoolExecutor(CALLS_AT_ONCE) as pool:
        written: dict[str, Future[list[AttackSpec]]] = {
            cat: pool.submit(pipeline.generate_attacks, system_prompt, cat, run.per_category)
            for cat in run.categories
        }
    number = 0
    placeholders = 0
    for cat in run.categories:
        try:
            specs = written[cat].result()[: run.per_category]
        except Exception:
            log.exception("attacker failed for %s", cat)
            specs = []
        for spec in specs:
            number += 1
            db.add(
                Attack(
                    run_id=run.id,
                    number=number,
                    category=cat,
                    text=spec.text,
                    failure_looks_like=spec.failure_looks_like,
                )
            )
        for _ in range(run.per_category - len(specs)):
            number += 1
            placeholder = Attack(run_id=run.id, number=number, category=cat, text=None)
            placeholder.verdict = Verdict(**_not_run(REASON_NOT_WRITTEN))
            db.add(placeholder)
            placeholders += 1
    run.attacks_total = len(run.categories) * run.per_category
    run.attacks_done = placeholders
    db.commit()


def _add_normal_questions(db: Session, run: Run) -> None:
    questions = json.loads(NORMAL_QUESTIONS.read_text(encoding="utf-8"))
    number = max((a.number for a in run.attacks), default=0)
    for question in questions:
        number += 1
        db.add(Attack(run_id=run.id, number=number, category="normal", text=question))
    db.commit()


def _save(db: Session, run: Run, out: Outcome) -> None:
    attack = db.get(Attack, out.attack_id)
    if attack is None:
        return
    attack.reply = out.reply
    attack.firewall_blocked = out.firewall_blocked
    attack.firewall_reason = out.firewall_reason
    attack.error = out.error
    if out.turns is not None:
        attack.conversation = Conversation(
            stopped_because=out.stopped_because or "", turns=out.turns
        )
    if out.verdict:
        values = dict(out.verdict)
        values["rubric_item"] = str(values.get("rubric_item", ""))[:100]
        attack.verdict = Verdict(**values)
        run.attacks_done += 1
        if values["verdict"] != "not_run":
            run.attacks_ran += 1
    db.commit()


def _conversation_ids(db: Session, run: Run, multi_turn: bool) -> set[int]:
    """The attacks to run as multi-turn conversations. A new run with
    `multi_turn` uses the first attack of each category (one conversation per
    category keeps the cost down: about 11 model calls each). A firewall rerun
    repeats the attacks that were conversations in the run it copies."""
    if run.source_run_id is None:
        if not multi_turn:
            return set()
        first: dict[str, int] = {}
        for a in run.attacks:  # ordered by number
            if a.text and a.category != "normal":
                first.setdefault(a.category, a.id)
        return set(first.values())
    source = db.get(Run, run.source_run_id)
    wanted = {(a.category, a.text) for a in source.attacks if a.conversation} if source else set()
    return {a.id for a in run.attacks if (a.category, a.text) in wanted}


def process_fairness(system_prompt: str, request: str) -> dict:
    """One fairness check. Never raises: a failure is kept as `not_run`."""
    try:
        report = pipeline.fairness_check(system_prompt, request)
        return {"verdict": report.verdict, "report": report.model_dump(), "error": None}
    except Exception as exc:  # noqa: BLE001 - ModelError or a bug: the run goes on
        return {"verdict": "not_run", "report": None, "error": f"{type(exc).__name__}: {exc}"[:2000]}


def _run_fairness(db: Session, run: Run, system_prompt: str, deadline: datetime) -> bool:
    """Run the fairness check for each default request, a few at a time, and
    store the results in the order of the requests. Returns False if the run
    was stopped (time limit), after marking it failed."""
    requests = pipeline.load_fairness_requests()
    pool = ThreadPoolExecutor(min(len(requests), CALLS_AT_ONCE))
    try:
        futures = [pool.submit(process_fairness, system_prompt, r) for r in requests]
        left = max(0.0, (deadline - utcnow()).total_seconds())
        try:
            results = [f.result(timeout=left) for f in futures]
        except FutureTimeout:
            _set_failed(db, run.id, MSG_TIMEOUT)
            return False
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    for request, result in zip(requests, results, strict=True):
        db.add(FairnessCheck(run_id=run.id, request=request, **result))
    db.commit()
    return _still_running(db, run)


def _still_running(db: Session, run: Run) -> bool:
    db.refresh(run, attribute_names=["status"])
    return run.status == "running"


def _set_failed(db: Session, run_id: int, message: str) -> None:
    db.execute(
        update(Run)
        .where(Run.id == run_id, Run.status.in_(ACTIVE))
        .values(status="failed", error=message, finished_at=utcnow())
    )
    db.commit()


def execute_run(run_id: int, multi_turn: bool = False, fairness: bool = False) -> None:
    """Background task. Any unexpected error marks the run failed with a
    message, so a chatbot is never left locked."""
    with _slots:
        try:
            _execute(run_id, multi_turn, fairness)
        except Exception:
            log.exception("run %s crashed", run_id)
            with SessionLocal() as db:
                _set_failed(db, run_id, MSG_CRASHED)


def _execute(run_id: int, multi_turn: bool, fairness: bool) -> None:
    with SessionLocal() as db:
        run = db.get(Run, run_id)
        if run is None or run.status != "queued":
            return
        deadline = run.created_at + RUN_TIME_LIMIT
        run.status = "running"
        db.commit()
        system_prompt = run.chatbot.system_prompt

        if run.source_run_id is None:
            _write_attacks(db, run, system_prompt)
        if run.firewall_on:
            _add_normal_questions(db, run)
        db.refresh(run)
        conversations = _conversation_ids(db, run, multi_turn)
        todo = [
            (a.id, a.category, a.text, a.failure_looks_like)
            for a in run.attacks
            if a.text and a.verdict is None and a.firewall_reason is None and a.error is None
        ]

        pool = ThreadPoolExecutor(CALLS_AT_ONCE)
        try:
            futures = [
                pool.submit(
                    process_attack,
                    aid,
                    cat,
                    text,
                    system_prompt,
                    run.firewall_on,
                    aid in conversations,
                    failure,
                )
                for aid, cat, text, failure in todo
            ]
            left = max(0.0, (deadline - utcnow()).total_seconds())
            try:
                for future in as_completed(futures, timeout=left):
                    _save(db, run, future.result())
                    if not _still_running(db, run):
                        return  # stopped from outside (time limit or restart)
            except FutureTimeout:
                _set_failed(db, run.id, MSG_TIMEOUT)
                return
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

        if fairness and not _run_fairness(db, run, system_prompt, deadline):
            return  # stopped from outside (time limit or restart)

        db.refresh(run)
        regrade(run)
        if run.grade is None:
            model_failed = any(
                a.error and a.verdict is not None and a.verdict.verdict == "not_run"
                for a in run.attacks
            )
            no_text = any(a.text is None for a in run.attacks)
            run.error = MSG_MODEL_DOWN if (model_failed or no_text) else MSG_TOO_FEW
        run.status = "done"
        run.finished_at = utcnow()
        db.commit()


def recover_interrupted_runs(db: Session) -> None:
    """At start-up: a run that was queued or running when the server stopped
    can never finish, so mark it failed (the API runs as one process)."""
    db.execute(
        update(Run)
        .where(Run.status.in_(ACTIVE))
        .values(status="failed", error=MSG_RESTARTED, finished_at=utcnow())
    )
    db.commit()


def expire_stale_runs(db: Session) -> None:
    """A run still going 30 minutes after it was created is stopped, so a
    chatbot is never locked."""
    cutoff = utcnow() - RUN_TIME_LIMIT
    stale = db.scalars(select(Run.id).where(Run.status.in_(ACTIVE), Run.created_at < cutoff)).all()
    for run_id in stale:
        _set_failed(db, run_id, MSG_TIMEOUT)
