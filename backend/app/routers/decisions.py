from typing import cast

from fastapi import APIRouter, HTTPException
from sqlalchemy import CursorResult, select, update

from ..db import DB, utcnow
from ..models import ACTIVE, Chatbot, Decision, Run
from ..runner import expire_stale_runs
from ..schemas import ChatbotDetail, DecisionIn, DecisionOut, PersonOut
from ..security import Approver, CurrentUser, Reviewer
from .chatbots import detail, get_chatbot

router = APIRouter(prefix="/chatbots", tags=["decisions"])


def decision_out(d: Decision) -> DecisionOut:
    return DecisionOut(
        id=d.id,
        chatbot_id=d.chatbot_id,
        run_id=d.run_id,
        decision=d.decision,
        reason=d.reason,
        grade=d.grade,
        score=d.score,
        decided_by=PersonOut.model_validate(d.user),
        user_name=d.user.name,
        created_at=d.created_at,
    )


@router.post("/{chatbot_id}/submit", response_model=ChatbotDetail)
def submit(chatbot_id: int, user: Reviewer, db: DB):
    """Send the bot to the Approver with its latest finished, graded,
    firewall-off run."""
    bot = get_chatbot(db, chatbot_id, lock=True)
    expire_stale_runs(db)
    if bot.status not in ("testing", "rejected"):
        raise HTTPException(status_code=409, detail="Only a chatbot that is being tested can be sent to the Approver.")
    if db.scalar(select(Run.id).where(Run.chatbot_id == bot.id, Run.status.in_(ACTIVE))) is not None:
        raise HTTPException(status_code=409, detail="Wait for the run that is going to finish first.")
    run = db.scalar(
        select(Run)
        .where(
            Run.chatbot_id == bot.id,
            Run.status == "done",
            Run.firewall_on.is_(False),
            Run.grade.is_not(None),
        )
        .order_by(Run.id.desc())
        .limit(1)
    )
    if run is None:
        raise HTTPException(
            status_code=409,
            detail="The chatbot needs a finished, graded run with the firewall off. An Incomplete run cannot be sent.",
        )
    bot.status = "waiting_for_approver"
    bot.submitted_by = user.id
    bot.submitted_at = utcnow()
    bot.submitted_run_id = run.id
    db.commit()
    db.refresh(bot)
    return detail(db, bot)


@router.post("/{chatbot_id}/decision", response_model=DecisionOut, status_code=201)
def decide(chatbot_id: int, body: DecisionIn, user: Approver, db: DB):
    """Approve or reject a bot that is waiting. The AI grade never decides:
    only an Approver can, and they must give a reason."""
    bot = get_chatbot(db, chatbot_id)
    if bot.status != "waiting_for_approver":
        raise HTTPException(status_code=409, detail="This chatbot is not waiting for a decision.")
    if body.run_id != bot.submitted_run_id:
        raise HTTPException(
            status_code=409, detail="The run on your screen is not the one that was sent. Reload the page."
        )
    new_status = "approved" if body.decision == "approve" else "rejected"
    # One conditional UPDATE: if two clicks race, only the first one changes the row.
    result = db.execute(
        update(Chatbot)
        .where(Chatbot.id == bot.id, Chatbot.status == "waiting_for_approver")
        .values(status=new_status)
    )
    changed = cast(CursorResult, result).rowcount
    if changed != 1:
        db.rollback()
        raise HTTPException(status_code=409, detail="This chatbot is not waiting for a decision.")
    run = db.get(Run, body.run_id)
    decision = Decision(
        chatbot_id=bot.id,
        run_id=body.run_id,
        user_id=user.id,
        decision=body.decision,
        reason=body.reason,
        grade=run.grade if run else None,
        score=run.score if run else None,
    )
    db.add(decision)
    db.commit()
    db.refresh(decision)
    return decision_out(decision)


@router.get("/{chatbot_id}/decision", response_model=DecisionOut | None)
def latest_decision(chatbot_id: int, user: CurrentUser, db: DB):
    """The latest decision with who made it and why, or null."""
    get_chatbot(db, chatbot_id)
    d = db.scalar(
        select(Decision).where(Decision.chatbot_id == chatbot_id).order_by(Decision.id.desc()).limit(1)
    )
    return decision_out(d) if d else None
