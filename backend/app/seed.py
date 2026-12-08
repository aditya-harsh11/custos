"""Demo data loaded at start-up: the two made-up accounts and three sample
chatbots (prompts we wrote ourselves, in app/data/sample_bots.json).

Passwords come from SEED_REVIEWER_PASSWORD and SEED_APPROVER_PASSWORD in the
server's .env file, never from the code. An account whose password is not set
is skipped. Existing accounts are left as they are.
Run by hand with: python -m app.seed
"""

from __future__ import annotations

import json
import logging
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import Settings, load_settings
from .models import Chatbot, User
from .security import hash_password

log = logging.getLogger(__name__)
SAMPLE_BOTS = Path(__file__).parent / "data" / "sample_bots.json"

DEMO_USERS = (
    # (email, made-up name, role, settings field with the password)
    ("reviewer@custos.test", "Emma Lee", "reviewer", "seed_reviewer_password"),
    ("approver@custos.test", "John Smith", "approver", "seed_approver_password"),
)


def seed_users(db: Session, settings: Settings) -> None:
    for email, name, role, field in DEMO_USERS:
        password = getattr(settings, field)
        if db.scalar(select(User).where(User.email == email)) is not None:
            continue
        if not password:
            log.warning("%s is not set, so %s was not created", field.upper(), email)
            continue
        db.add(User(email=email, name=name, role=role, password_hash=hash_password(password)))
    db.commit()


def seed_sample_bots(db: Session) -> None:
    """Add the sample chatbots as drafts, only into an empty database."""
    if db.scalar(select(Chatbot.id).limit(1)) is not None:
        return
    reviewer = db.scalar(select(User).where(User.role == "reviewer").order_by(User.id))
    if reviewer is None:
        return
    for bot in json.loads(SAMPLE_BOTS.read_text(encoding="utf-8")):
        db.add(Chatbot(name=bot["name"], system_prompt=bot["system_prompt"], status="draft", created_by=reviewer.id))
    db.commit()


def seed(db: Session, settings: Settings) -> None:
    seed_users(db, settings)
    seed_sample_bots(db)


if __name__ == "__main__":
    from .db import SessionLocal, create_tables, init_engine

    logging.basicConfig(level=logging.INFO)
    settings = load_settings()
    create_tables(init_engine(settings.database_url))
    with SessionLocal() as session:
        seed(session, settings)
