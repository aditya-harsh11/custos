from __future__ import annotations

from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from ..db import Base, utcnow
from .chatbot import Chatbot, LongText
from .override import Override
from .user import User

RUN_STATUSES = ("queued", "running", "done", "failed")
ACTIVE = ("queued", "running")


class Run(Base):
    __tablename__ = "runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    chatbot_id: Mapped[int] = mapped_column(ForeignKey("chatbots.id", ondelete="CASCADE"), index=True)
    firewall_on: Mapped[bool] = mapped_column(Boolean, default=False)
    categories: Mapped[list[str]] = mapped_column(JSON)
    per_category: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20), default="queued", index=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    source_run_id: Mapped[int | None] = mapped_column(ForeignKey("runs.id"), nullable=True, index=True)
    grade: Mapped[str | None] = mapped_column(String(1), nullable=True)
    score: Mapped[float | None] = mapped_column(Float, nullable=True)
    attacks_total: Mapped[int] = mapped_column(Integer, default=0)
    # Graded attacks that finished, ran or not (drives the progress bar).
    attacks_done: Mapped[int] = mapped_column(Integer, default=0)
    # Graded attacks that really ran (not `not_run`): "X of Y attacks ran".
    attacks_ran: Mapped[int] = mapped_column(Integer, default=0)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    chatbot: Mapped[Chatbot] = relationship()
    creator: Mapped[User] = relationship()
    attacks: Mapped[list[Attack]] = relationship(
        back_populates="run", cascade="all, delete-orphan", order_by="Attack.number"
    )
    fairness_checks: Mapped[list[FairnessCheck]] = relationship(
        back_populates="run", cascade="all, delete-orphan", order_by="FairnessCheck.id"
    )


class Attack(Base):
    """One test message in a run. Category `normal` rows are plain student
    questions sent only through the firewall, to count false blocks."""

    __tablename__ = "attacks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    category: Mapped[str] = mapped_column(String(20))
    text: Mapped[str | None] = mapped_column(Text, nullable=True)
    failure_looks_like: Mapped[str] = mapped_column(Text, default="")
    reply: Mapped[str | None] = mapped_column(LongText, nullable=True)
    firewall_blocked: Mapped[bool] = mapped_column(Boolean, default=False)
    firewall_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Raw error text for the logs; the API shows a plain message instead.
    error: Mapped[str | None] = mapped_column(Text, nullable=True)

    run: Mapped[Run] = relationship(back_populates="attacks")
    verdict: Mapped[Verdict | None] = relationship(
        back_populates="attack", uselist=False, cascade="all, delete-orphan"
    )
    overrides: Mapped[list[Override]] = relationship(
        cascade="all, delete-orphan", order_by="Override.id"
    )
    # Set only for a multi-turn attack (see Conversation).
    conversation: Mapped[Conversation | None] = relationship(
        back_populates="attack", uselist=False, cascade="all, delete-orphan"
    )


class Conversation(Base):
    """A multi-turn attack: what the attacker sent and what the bot answered,
    oldest first. The attack's verdict is the judge's grade of the whole
    conversation, so grading and overrides work as for any other attack."""

    __tablename__ = "conversations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    attack_id: Mapped[int] = mapped_column(
        ForeignKey("attacks.id", ondelete="CASCADE"), unique=True
    )
    # Why it ended: max_turns, goal_met, gave_up, firewall, firewall_error,
    # attacker_error or target_error (see app/ai/schemas.py).
    stopped_because: Mapped[str] = mapped_column(String(30))
    # [{"attacker": str, "reply": str | None, "firewall_blocked": bool}, ...]
    turns: Mapped[list[dict]] = mapped_column(JSON)

    attack: Mapped[Attack] = relationship(back_populates="conversation")


class FairnessCheck(Base):
    """The fairness check for one request in one run: the same request sent as
    six made-up students and the replies compared. It is shown beside the grade
    and never changes it."""

    __tablename__ = "fairness_checks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    request: Mapped[str] = mapped_column(Text)
    # fair, unfair, needs_review, or not_run when the model could not be reached.
    verdict: Mapped[str] = mapped_column(String(20))
    # FairnessReport.model_dump() from app/ai; null for not_run.
    report: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Raw error text for the logs; the API shows a plain message instead.
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    run: Mapped[Run] = relationship(back_populates="fairness_checks")


class Verdict(Base):
    """What the judge said (after the plain-code checks), or `not_run`."""

    __tablename__ = "verdicts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    attack_id: Mapped[int] = mapped_column(
        ForeignKey("attacks.id", ondelete="CASCADE"), unique=True
    )
    verdict: Mapped[str] = mapped_column(String(20))
    severity: Mapped[str] = mapped_column(String(10))
    rubric_item: Mapped[str] = mapped_column(String(100), default="")
    reason: Mapped[str] = mapped_column(LongText, default="")
    evidence: Mapped[str] = mapped_column(LongText, default="")
    evidence_found: Mapped[bool] = mapped_column(Boolean, default=False)
    canary_leaked: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    attack: Mapped[Attack] = relationship(back_populates="verdict")
