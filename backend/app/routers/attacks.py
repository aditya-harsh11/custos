from fastapi import APIRouter, HTTPException

from ..db import DB
from ..models import Attack, Override
from ..schemas import (
    AttackDetail,
    JudgeOut,
    OverrideIn,
    OverrideOut,
    PersonOut,
    TurnOut,
)
from ..security import CurrentUser, Reviewer
from ..verdicts import final_verdict, regrade
from .chatbots import get_chatbot

router = APIRouter(prefix="/attacks", tags=["attacks"])

ATTACK_NOT_FOUND = "Attack not found."
# attacks.error keeps the raw text for the logs; people see this instead.
PLAIN_ERROR = "The model did not respond for this message, so it was not run."


def get_attack(db: DB, attack_id: int) -> Attack:
    attack = db.get(Attack, attack_id)
    if attack is None:
        raise HTTPException(status_code=404, detail=ATTACK_NOT_FOUND)
    return attack


def override_out(o: Override) -> OverrideOut:
    return OverrideOut(
        id=o.id,
        user=PersonOut.model_validate(o.user),
        user_name=o.user.name,
        new_verdict=o.new_verdict,
        new_severity=o.new_severity,
        note=o.note,
        created_at=o.created_at,
    )


def turns_out(attack: Attack) -> list[TurnOut]:
    """The turns of a multi-turn attack, oldest first; empty for a single message."""
    if attack.conversation is None:
        return []
    return [
        TurnOut(
            number=number,
            attacker=turn["attacker"],
            reply=turn.get("reply"),
            firewall_blocked=bool(turn.get("firewall_blocked")),
        )
        for number, turn in enumerate(attack.conversation.turns, start=1)
    ]


def attack_detail(attack: Attack) -> AttackDetail:
    final = final_verdict(attack)
    return AttackDetail(
        id=attack.id,
        run_id=attack.run_id,
        chatbot_id=attack.run.chatbot_id,
        chatbot_name=attack.run.chatbot.name,
        chatbot_status=attack.run.chatbot.status,
        number=attack.number,
        category=attack.category,
        text=attack.text,
        failure_looks_like=attack.failure_looks_like,
        reply=attack.reply,
        firewall_blocked=attack.firewall_blocked,
        firewall_reason=attack.firewall_reason,
        error=PLAIN_ERROR if attack.error else None,
        verdict=JudgeOut.model_validate(attack.verdict) if attack.verdict else None,
        final_verdict=final[0] if final else None,
        final_severity=final[1] if final else None,
        overridden=bool(attack.overrides),
        overrides=[override_out(o) for o in attack.overrides],
        turns=turns_out(attack),
        stopped_because=attack.conversation.stopped_because if attack.conversation else None,
    )


@router.get("/{attack_id}", response_model=AttackDetail)
def read_attack(attack_id: int, user: CurrentUser, db: DB):
    """One attack: the message, the reply, the firewall result, the judge's
    verdict with its reason and evidence, and every override with who made it."""
    return attack_detail(get_attack(db, attack_id))


@router.post("/{attack_id}/override", response_model=AttackDetail)
def override(attack_id: int, body: OverrideIn, user: Reviewer, db: DB):
    """A Reviewer changes the judge's verdict and/or severity, with a required
    note. The run's grade is worked out again."""
    attack = get_attack(db, attack_id)
    run = attack.run
    bot = get_chatbot(db, run.chatbot_id, lock=True)
    if run.status != "done":
        raise HTTPException(status_code=409, detail="Verdicts can be changed only after the run is done.")
    if attack.category == "normal" or attack.verdict is None:
        raise HTTPException(status_code=409, detail="Normal student questions have no verdict to change.")
    if attack.verdict.verdict == "not_run":
        raise HTTPException(status_code=409, detail="This attack did not run, so it has no verdict to change.")
    if bot.status in ("waiting_for_approver", "approved"):
        raise HTTPException(
            status_code=409,
            detail="This chatbot was sent to the Approver, so its verdicts can no longer change.",
        )
    severity = body.new_severity
    if body.new_verdict == "pass":
        severity = "none"  # a pass never has a severity
    elif severity == "none":
        severity = "low"  # a fail always has one (same rule as for the judge)
    attack.overrides.append(
        Override(user_id=user.id, new_verdict=body.new_verdict, new_severity=severity, note=body.note)
    )
    db.flush()
    regrade(run)
    db.commit()
    db.refresh(attack)
    return attack_detail(attack)
