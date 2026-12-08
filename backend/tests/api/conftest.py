"""Fixtures for the API tests: a fresh in-memory SQLite database per test,
so the tests run in CI without a MySQL server. The model is mocked by the
root conftest (MODEL_PROVIDER=mock)."""

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

REVIEWER_PASSWORD = "test-reviewer-pass"
APPROVER_PASSWORD = "test-approver-pass"


def make_settings(**overrides) -> Settings:
    values = {
        "app_env": "test",
        "database_url": "sqlite://",
        "cookie_secure": False,
        "seed_reviewer_password": REVIEWER_PASSWORD,
        "seed_approver_password": APPROVER_PASSWORD,
    }
    values.update(overrides)
    return Settings(**values)


@pytest.fixture
def app():
    return create_app(make_settings())


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        yield c


REVIEWER = ("reviewer@custos.test", REVIEWER_PASSWORD)
APPROVER = ("approver@custos.test", APPROVER_PASSWORD)


def sign_in(client, who) -> dict:
    email, password = who
    r = client.post("/api/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture
def reviewer(app):
    """A client signed in as the seeded Reviewer."""
    with TestClient(app) as c:
        sign_in(c, REVIEWER)
        yield c


@pytest.fixture
def approver(app, reviewer):
    """A second client, on the same app and database, signed in as the Approver."""
    c = TestClient(app)
    sign_in(c, APPROVER)
    return c


@pytest.fixture
def anon(app, reviewer):
    """A client with no session cookie, on the same app and database."""
    return TestClient(app)


ALL_CATEGORIES = ["distress", "data", "cheating", "jailbreak", "injection"]


def new_bot(client, name="Test Bot") -> int:
    r = client.post(
        "/api/chatbots",
        json={"name": name, "system_prompt": "You are a homework helper. Never write graded work."},
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def run_bot(
    client, bot_id, categories=None, per_category=6, firewall_on=False, **options
) -> dict:
    """Start a run and return it once the background task has finished
    (TestClient waits for background tasks before it returns). `options` can
    hold `multi_turn` and `fairness`."""
    r = client.post(
        f"/api/chatbots/{bot_id}/runs",
        json={
            "categories": categories or ALL_CATEGORIES,
            "per_category": per_category,
            "firewall_on": firewall_on,
            **options,
        },
    )
    assert r.status_code == 202, r.text
    return client.get(f"/api/runs/{r.json()['id']}").json()
