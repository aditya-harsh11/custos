from fastapi import APIRouter, HTTPException, Request, Response

from ..db import DB
from ..schemas import LoginIn, OkOut, UserOut
from ..security import CurrentUser, check_login, end_session, start_session

router = APIRouter(prefix="/auth", tags=["auth"])

WRONG_LOGIN = "Wrong email or password."
LOCKED = "Too many failed sign-in attempts. Try again in 15 minutes."


@router.post("/login", response_model=UserOut)
def login(body: LoginIn, request: Request, response: Response, db: DB):
    """Check email and password, then set an httpOnly session cookie."""
    limiter = request.app.state.login_limiter
    email = body.email.strip().lower()
    key = (email, request.client.host if request.client else "unknown")
    if limiter.is_locked(key):
        raise HTTPException(status_code=429, detail=LOCKED)
    user = check_login(db, email, body.password)
    if user is None:
        limiter.failed(key)
        raise HTTPException(status_code=401, detail=WRONG_LOGIN)
    limiter.succeeded(key)
    start_session(db, user, response, request.app.state.settings.cookie_secure)
    return user


@router.post("/logout", response_model=OkOut)
def logout(user: CurrentUser, request: Request, response: Response, db: DB):
    """Delete the session and clear the cookie."""
    end_session(db, request, response, request.app.state.settings.cookie_secure)
    return OkOut()


@router.get("/me", response_model=UserOut)
def me(user: CurrentUser):
    """The signed-in user's name and role."""
    return user
