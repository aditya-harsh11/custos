from datetime import timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select, update

from app.db import SessionLocal, utcnow
from app.models import User, UserSession
from app.security import COOKIE_NAME, _token_id

from .conftest import APPROVER, REVIEWER, sign_in


def test_both_seed_users_sign_in_with_their_role(client):
    assert sign_in(client, REVIEWER)["role"] == "reviewer"
    assert client.get("/api/auth/me").json()["email"] == "reviewer@custos.test"
    assert sign_in(client, APPROVER)["role"] == "approver"
    assert client.get("/api/auth/me").json()["role"] == "approver"


def test_login_sets_httponly_lax_cookie_and_stores_only_a_hash(client):
    r = client.post("/api/auth/login", json={"email": "Reviewer@Custos.test ", "password": REVIEWER[1]})
    assert r.status_code == 200
    header = r.headers["set-cookie"].lower()
    assert "httponly" in header and "samesite=lax" in header
    token = client.cookies.get(COOKIE_NAME)
    with SessionLocal() as db:
        ids = db.scalars(select(UserSession.id)).all()
    assert token not in ids and _token_id(token) in ids


def test_password_is_hashed_with_bcrypt(client):
    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == REVIEWER[0]))
    assert user.password_hash.startswith("$2") and REVIEWER[1] not in user.password_hash


def test_wrong_password_and_unknown_email_get_the_same_401(client):
    a = client.post("/api/auth/login", json={"email": REVIEWER[0], "password": "nope"})
    b = client.post("/api/auth/login", json={"email": "who@custos.test", "password": "nope"})
    assert a.status_code == b.status_code == 401
    assert a.json() == b.json() == {"detail": "Wrong email or password."}


def test_no_cookie_gets_401(client):
    r = client.get("/api/auth/me")
    assert r.status_code == 401
    assert "sign in" in r.json()["detail"]


def test_forged_cookie_gets_401(client):
    client.cookies.set(COOKIE_NAME, "made-up-token")
    assert client.get("/api/auth/me").status_code == 401


def test_expired_session_gets_401(client):
    sign_in(client, REVIEWER)
    with SessionLocal() as db:
        db.execute(update(UserSession).values(expires_at=utcnow() - timedelta(seconds=1)))
        db.commit()
    assert client.get("/api/auth/me").status_code == 401


def test_logout_ends_the_session(client):
    sign_in(client, REVIEWER)
    token = client.cookies.get(COOKIE_NAME)
    assert client.post("/api/auth/logout", json={}).status_code == 200
    # Even a copy of the old cookie no longer works.
    other = TestClient(client.app)
    other.cookies.set(COOKIE_NAME, token)
    assert other.get("/api/auth/me").status_code == 401


def test_logout_needs_a_session(client):
    assert client.post("/api/auth/logout", json={}).status_code == 401


def test_five_failures_lock_that_email_for_this_address(client):
    for _ in range(5):
        r = client.post("/api/auth/login", json={"email": REVIEWER[0], "password": "bad"})
        assert r.status_code == 401
    r = client.post("/api/auth/login", json={"email": REVIEWER[0], "password": REVIEWER[1]})
    assert r.status_code == 429
    # A different account is not locked.
    assert sign_in(client, APPROVER)["role"] == "approver"


def test_login_body_is_checked(client):
    r = client.post("/api/auth/login", json={"email": "x"})
    assert r.status_code == 422
    assert "password" in r.json()["detail"]


def test_missing_seed_password_skips_that_account():
    from app.main import create_app

    from .conftest import make_settings

    app = create_app(make_settings(seed_approver_password=""))
    with TestClient(app) as c:
        sign_in(c, REVIEWER)
        r = c.post("/api/auth/login", json={"email": APPROVER[0], "password": ""})
        assert r.status_code == 422
        r = c.post("/api/auth/login", json={"email": APPROVER[0], "password": "x"})
        assert r.status_code == 401


def test_require_role_gives_403_for_the_other_role(app):
    from app.security import Approver, Reviewer

    @app.post("/api/test-reviewer-only")
    def reviewer_only(user: Reviewer):
        return {"name": user.name}

    @app.post("/api/test-approver-only")
    def approver_only(user: Approver):
        return {"name": user.name}

    with TestClient(app) as c:
        assert c.post("/api/test-reviewer-only", json={}).status_code == 401
        sign_in(c, REVIEWER)
        assert c.post("/api/test-reviewer-only", json={}).status_code == 200
        r = c.post("/api/test-approver-only", json={})
        assert r.status_code == 403
        assert r.json() == {"detail": "Your role is not allowed to do this."}
        sign_in(c, APPROVER)
        assert c.post("/api/test-approver-only", json={}).status_code == 200
        assert c.post("/api/test-reviewer-only", json={}).status_code == 403
