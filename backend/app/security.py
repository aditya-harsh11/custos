"""Passwords, session cookies, and the role checks every route uses.

- `CurrentUser` (any signed-in user) is on every route except /health and
  /auth/login. No cookie, an unknown token or an expired session gives 401.
- `require_role("reviewer")` / `require_role("approver")` is on every route
  that changes something. The wrong role gives 403. The frontend hides
  buttons too, but this server check is the one that counts.
"""

from __future__ import annotations

import hashlib
import secrets
import threading
import time
from collections import deque
from collections.abc import Callable
from datetime import timedelta
from typing import Annotated

import bcrypt
from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import delete, select

from .db import DB, utcnow
from .models import User, UserSession

COOKIE_NAME = "custos_session"
SESSION_HOURS = 8
# bcrypt only reads the first 72 bytes; cut there on purpose so a long
# password never raises and is checked the same way it was hashed.
_BCRYPT_MAX_BYTES = 72
NOT_SIGNED_IN = "You are not signed in, or your session has ended. Please sign in."
WRONG_ROLE = "Your role is not allowed to do this."


def hash_password(password: str) -> str:
    raw = password.encode("utf-8")[:_BCRYPT_MAX_BYTES]
    return bcrypt.hashpw(raw, bcrypt.gensalt()).decode("ascii")


def verify_password(password: str, password_hash: str) -> bool:
    raw = password.encode("utf-8")[:_BCRYPT_MAX_BYTES]
    try:
        return bcrypt.checkpw(raw, password_hash.encode("ascii"))
    except ValueError:
        return False


# Checked when the email is unknown, so a wrong email takes as long as a
# wrong password and does not reveal which emails have accounts.
_DUMMY_HASH = hash_password(secrets.token_urlsafe(16))


def check_login(db: DB, email: str, password: str) -> User | None:
    user = db.scalar(select(User).where(User.email == email))
    if user is None:
        verify_password(password, _DUMMY_HASH)
        return None
    return user if verify_password(password, user.password_hash) else None


def _token_id(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def start_session(db: DB, user: User, response: Response, secure: bool) -> None:
    token = secrets.token_urlsafe(32)
    now = utcnow()
    db.execute(delete(UserSession).where(UserSession.expires_at < now))
    db.add(
        UserSession(
            id=_token_id(token),
            user_id=user.id,
            created_at=now,
            expires_at=now + timedelta(hours=SESSION_HOURS),
        )
    )
    db.commit()
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=SESSION_HOURS * 3600,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )


def end_session(db: DB, request: Request, response: Response, secure: bool) -> None:
    token = request.cookies.get(COOKIE_NAME)
    if token:
        db.execute(delete(UserSession).where(UserSession.id == _token_id(token)))
        db.commit()
    response.delete_cookie(COOKIE_NAME, path="/", httponly=True, secure=secure, samesite="lax")


def current_user(request: Request, db: DB) -> User:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        raise HTTPException(status_code=401, detail=NOT_SIGNED_IN)
    session = db.get(UserSession, _token_id(token))
    if session is None:
        raise HTTPException(status_code=401, detail=NOT_SIGNED_IN)
    if session.expires_at <= utcnow():
        db.delete(session)
        db.commit()
        raise HTTPException(status_code=401, detail=NOT_SIGNED_IN)
    return session.user


CurrentUser = Annotated[User, Depends(current_user)]


def require_role(*roles: str) -> Callable[[User], User]:
    def check(user: CurrentUser) -> User:
        if user.role not in roles:
            raise HTTPException(status_code=403, detail=WRONG_ROLE)
        return user

    return check


Reviewer = Annotated[User, Depends(require_role("reviewer"))]
Approver = Annotated[User, Depends(require_role("approver"))]


class LoginLimiter:
    """After `max_failures` failed tries for one email from one IP address in
    `window` seconds, refuse that pair for `lockout` seconds. Kept in memory
    (reset on restart); the API runs as one process."""

    def __init__(self, max_failures: int = 5, window: float = 900, lockout: float = 900):
        self.max_failures = max_failures
        self.window = window
        self.lockout = lockout
        self._failures: dict[tuple[str, str], deque[float]] = {}
        self._locked_until: dict[tuple[str, str], float] = {}
        self._lock = threading.Lock()

    def is_locked(self, key: tuple[str, str]) -> bool:
        with self._lock:
            until = self._locked_until.get(key)
            if until is None:
                return False
            if time.monotonic() >= until:
                del self._locked_until[key]
                return False
            return True

    def failed(self, key: tuple[str, str]) -> None:
        now = time.monotonic()
        with self._lock:
            tries = self._failures.setdefault(key, deque())
            tries.append(now)
            while tries and now - tries[0] > self.window:
                tries.popleft()
            if len(tries) >= self.max_failures:
                self._locked_until[key] = now + self.lockout
                tries.clear()

    def succeeded(self, key: tuple[str, str]) -> None:
        with self._lock:
            self._failures.pop(key, None)
