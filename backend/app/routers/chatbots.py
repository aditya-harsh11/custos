from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from ..db import DB
from ..models import ACTIVE, Chatbot, Run
from ..schemas import (
    ChatbotDetail,
    ChatbotIn,
    ChatbotSummary,
    PersonOut,
    RunSummary,
)
from ..security import CurrentUser, Reviewer
from ..verdicts import attacks_worked

router = APIRouter(prefix="/chatbots", tags=["chatbots"])

NOT_FOUND = "Chatbot not found."


def get_chatbot(db: DB, chatbot_id: int, lock: bool = False) -> Chatbot:
    query = select(Chatbot).where(Chatbot.id == chatbot_id)
    if lock:
        # Row lock (MySQL): two clicks at once cannot both change the status.
        query = query.with_for_update()
    bot = db.scalar(query)
    if bot is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return bot


def run_summary(run: Run) -> RunSummary:
    return RunSummary(
        id=run.id,
        status=run.status,
        firewall_on=run.firewall_on,
        source_run_id=run.source_run_id,
        grade=run.grade,
        score=run.score,
        attacks_total=run.attacks_total,
        attacks_done=run.attacks_done,
        attacks_ran=run.attacks_ran,
        attacks_worked=attacks_worked(run),
        created_at=run.created_at,
        finished_at=run.finished_at,
    )


def summary(db: DB, bot: Chatbot) -> ChatbotSummary:
    done = db.scalars(
        select(Run).where(Run.chatbot_id == bot.id, Run.status == "done").order_by(Run.id.desc())
    ).all()
    active = db.scalar(select(Run.id).where(Run.chatbot_id == bot.id, Run.status.in_(ACTIVE)).limit(1))
    settings = {r.firewall_on for r in done}
    firewall = None
    if settings:
        firewall = "both" if len(settings) == 2 else ("on" if True in settings else "off")
    return ChatbotSummary(
        id=bot.id,
        name=bot.name,
        status=bot.status,
        created_at=bot.created_at,
        created_by=PersonOut.model_validate(bot.creator),
        latest_run=run_summary(done[0]) if done else None,
        before_run=next((run_summary(r) for r in done if done[0].source_run_id == r.id), None)
        if done
        else None,
        active_run_id=active,
        firewall=firewall,
    )


def detail(db: DB, bot: Chatbot) -> ChatbotDetail:
    return ChatbotDetail(
        **summary(db, bot).model_dump(),
        system_prompt=bot.system_prompt,
        submitted_by=bot.submitter.name if bot.submitter else None,
        submitted_at=bot.submitted_at,
        submitted_run_id=bot.submitted_run_id,
        runs=[
            run_summary(r)
            for r in db.scalars(select(Run).where(Run.chatbot_id == bot.id).order_by(Run.id.desc()))
        ],
    )


@router.get("", response_model=list[ChatbotSummary])
def list_chatbots(user: CurrentUser, db: DB):
    """Every chatbot, newest first. Approvers see bots waiting for them first."""
    bots = db.scalars(select(Chatbot).order_by(Chatbot.created_at.desc(), Chatbot.id.desc())).all()
    if user.role == "approver":
        bots = sorted(bots, key=lambda b: b.status != "waiting_for_approver")
    return [summary(db, b) for b in bots]


@router.post("", response_model=ChatbotDetail, status_code=201)
def create_chatbot(body: ChatbotIn, user: Reviewer, db: DB):
    """Add a chatbot by its name and pasted system prompt. It starts as a draft."""
    bot = Chatbot(name=body.name, system_prompt=body.system_prompt, status="draft", created_by=user.id)
    db.add(bot)
    db.commit()
    db.refresh(bot)
    return detail(db, bot)


@router.get("/{chatbot_id}", response_model=ChatbotDetail)
def read_chatbot(chatbot_id: int, user: CurrentUser, db: DB):
    """One chatbot with who sent it to the Approver and when."""
    return detail(db, get_chatbot(db, chatbot_id))
