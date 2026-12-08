from fastapi.testclient import TestClient

from app.main import create_app

from .conftest import make_settings


def test_health_reports_database_ok(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "database": "ok"}


def test_post_without_json_is_refused(client):
    r = client.post("/api/health", content="a=b", headers={"content-type": "application/x-www-form-urlencoded"})
    assert r.status_code == 415
    assert "application/json" in r.json()["detail"]


def test_unknown_route_is_404(client):
    assert client.get("/api/nope").status_code == 404


def test_production_refuses_example_passwords():
    settings = make_settings(app_env="production", seed_reviewer_password="change-me-reviewer")
    try:
        create_app(settings)
    except RuntimeError as exc:
        assert "SEED_REVIEWER_PASSWORD" in str(exc)
    else:
        raise AssertionError("production start with example password should fail")


def test_unexpected_error_returns_message_not_crash(app):
    @app.get("/api/boom")
    def boom():
        raise ZeroDivisionError

    with TestClient(app, raise_server_exceptions=False) as c:
        r = c.get("/api/boom")
    assert r.status_code == 500
    assert r.json() == {"detail": "Something went wrong on the server. Please try again."}


def test_model_error_returns_503_message(app):
    from app.ai.model import ModelError

    @app.get("/api/model-down")
    def down():
        raise ModelError("timeout")

    with TestClient(app) as c:
        r = c.get("/api/model-down")
    assert r.status_code == 503
    assert "model is not responding" in r.json()["detail"]
