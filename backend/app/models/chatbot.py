from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.dialects import mysql
from sqlalchemy.orm import Mapped, mapped_column, relationship

from ..db import Base, utcnow
from .user import User

# MySQL TEXT holds 64 KB; a 20,000-character prompt in utf8mb4 can be larger.
LongText = Text().with_variant(mysql.MEDIUMTEXT(), "mysql")

# draft -> testing (a run starts) -> waiting_for_approver (submit) -> approved | rejected
STATUSES = ("draft", "testing", "waiting_for_approver", "approved", "rejected")


class Chatbot(Base):
    __tablename__ = "chatbots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100))
    system_prompt: Mapped[str] = mapped_column(LongText)
    status: Mapped[str] = mapped_column(String(30), default="draft", index=True)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    submitted_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # The run the Approver judges. A plain integer: runs belong to chatbots, and
    # a foreign key in both directions would make the tables depend on each other.
    submitted_run_id: Mapped[int | None] = mapped_column(Integer, nullable=True)

    creator: Mapped[User] = relationship(foreign_keys=[created_by])
    submitter: Mapped[User | None] = relationship(foreign_keys=[submitted_by])
