"""Database engine, sessions and the declarative base."""

from __future__ import annotations

import logging
import time
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Annotated

from fastapi import Depends
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import StaticPool

log = logging.getLogger(__name__)


class Base(DeclarativeBase):
    pass


SessionLocal = sessionmaker(autoflush=False, expire_on_commit=False)
_engine: Engine | None = None


def utcnow() -> datetime:
    """Naive UTC time, the way MySQL DATETIME stores it."""
    return datetime.now(UTC).replace(tzinfo=None)


def init_engine(url: str) -> Engine:
    """Create the engine and bind SessionLocal to it."""
    global _engine
    if url.startswith("sqlite"):
        # Tests: one shared in-memory database for every thread.
        engine = create_engine(
            url, connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
    else:
        engine = create_engine(url, pool_pre_ping=True, pool_recycle=3600)
    SessionLocal.configure(bind=engine)
    _engine = engine
    return engine


def get_engine() -> Engine:
    if _engine is None:
        raise RuntimeError("init_engine() has not been called")
    return _engine


def wait_for_database(engine: Engine, attempts: int = 30, delay: float = 2.0) -> None:
    """MySQL can take a few seconds to accept connections after its container starts."""
    for attempt in range(1, attempts + 1):
        try:
            with engine.connect() as conn:
                conn.execute(text("SELECT 1"))
            return
        except Exception as exc:  # any connection error means "not yet"
            if attempt == attempts:
                raise
            log.info("Database not ready (%s), retry %d/%d", type(exc).__name__, attempt, attempts)
            time.sleep(delay)


def create_tables(engine: Engine) -> None:
    from . import models  # noqa: F401 - registers every table on Base.metadata

    Base.metadata.create_all(engine)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


DB = Annotated[Session, Depends(get_db)]
