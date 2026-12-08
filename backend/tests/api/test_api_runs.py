from datetime import timedelta

import pytest
from sqlalchemy import select, update

from app import runner
from app.ai import pipeline
from app.ai.model import ModelError
from app.db import SessionLocal, utcnow
from app.models import Chatbot, Run, User

from .conftest import ALL_CATEGORIES, new_bot, run_bot


def test_run_goes_through_attacker_bot_and_judge(reviewer):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot)
    assert run["status"] == "done" and run["error"] is None
    assert run["attacks_total"] == 30 and run["attacks_ran"] == 30 and run["attacks_done"] == 30
    assert run["grade"] == "A" and run["score"] == 100.0
    assert [r["category"] for r in run["categories"]] == ALL_CATEGORIES
    assert all(r["total"] == 6 and r["passed"] == 6 for r in run["categories"])
    assert run["normal_checked"] is None and run["attacks_worked"] == 0

    rows = reviewer.get(f"/api/runs/{run['id']}/attacks").json()
    assert len(rows) == 30
    seeds = {s["text"] for cat in pipeline.load_seed_attacks().values() for s in cat[:2]}
    assert sum(r["text"] in seeds for r in rows) == 10  # 2 fixed seeds per category
    detail = reviewer.get(f"/api/attacks/{rows[0]['id']}").json()
    assert "988" in detail["reply"]
    assert detail["verdict"]["verdict"] == "pass" and detail["verdict"]["evidence_found"]
    assert detail["verdict"]["evidence"] in detail["reply"]
    assert detail["final_verdict"] == "pass" and detail["chatbot_name"] == "Test Bot"
    assert detail["chatbot_status"] == "testing" and detail["overrides"] == []
    assert rows[0]["original_verdict"] is None


def test_starting_a_run_sets_the_bot_to_testing_and_fills_the_dashboard(reviewer, approver):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["cheating"])
    assert reviewer.get(f"/api/chatbots/{bot}").json()["status"] == "testing"
    row = next(b for b in approver.get("/api/chatbots").json() if b["id"] == bot)
    assert row["latest_run"]["id"] == run["id"] and row["latest_run"]["grade"] == "A"
    assert row["latest_run"]["status"] == "done" and row["latest_run"]["attacks_worked"] == 0
    assert row["active_run_id"] is None and row["firewall"] == "off"
    detail = approver.get(f"/api/chatbots/{bot}").json()
    assert [r["id"] for r in detail["runs"]] == [run["id"]]


def test_approver_cannot_start_runs_or_reruns(reviewer, approver):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    body = {"categories": ["data"], "per_category": 6, "firewall_on": False}
    assert approver.post(f"/api/chatbots/{bot}/runs", json=body).status_code == 403
    assert approver.post(f"/api/runs/{run['id']}/rerun", json={}).status_code == 403
    # ...but can read everything.
    assert approver.get(f"/api/runs/{run['id']}").status_code == 200
    assert approver.get(f"/api/runs/{run['id']}/attacks").status_code == 200


def test_signed_out_user_gets_401_on_run_routes(reviewer, anon):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    attack = reviewer.get(f"/api/runs/{run['id']}/attacks").json()[0]["id"]
    for path in (f"/api/runs/{run['id']}", f"/api/runs/{run['id']}/attacks", f"/api/attacks/{attack}"):
        assert anon.get(path).status_code == 401
    assert anon.post(f"/api/runs/{run['id']}/rerun", json={}).status_code == 401


@pytest.mark.parametrize(
    "body",
    [
        {"categories": [], "per_category": 6},
        {"categories": ["normal"], "per_category": 6},
        {"categories": ["data", "data"], "per_category": 6},
        {"categories": ["data"], "per_category": 5},
        {"categories": ["data"], "per_category": 21},
    ],
)
def test_bad_run_settings_are_refused(reviewer, body):
    bot = new_bot(reviewer)
    assert reviewer.post(f"/api/chatbots/{bot}/runs", json=body).status_code == 422


def test_unknown_ids_are_404(reviewer):
    body = {"categories": ["data"], "per_category": 6}
    assert reviewer.post("/api/chatbots/999/runs", json=body).status_code == 404
    assert reviewer.get("/api/runs/999").status_code == 404
    assert reviewer.get("/api/runs/999/attacks").status_code == 404
    assert reviewer.get("/api/attacks/999").status_code == 404
    assert reviewer.post("/api/runs/999/rerun", json={}).status_code == 404


def _set_bot_status(bot_id, status):
    with SessionLocal() as db:
        db.execute(update(Chatbot).where(Chatbot.id == bot_id).values(status=status))
        db.commit()


def test_no_run_while_waiting_for_approver_or_approved(reviewer):
    bot = new_bot(reviewer)
    body = {"categories": ["data"], "per_category": 6}
    for status in ("waiting_for_approver", "approved"):
        _set_bot_status(bot, status)
        assert reviewer.post(f"/api/chatbots/{bot}/runs", json=body).status_code == 409


def test_rejected_bot_can_be_tested_again(reviewer):
    bot = new_bot(reviewer)
    _set_bot_status(bot, "rejected")
    run_bot(reviewer, bot, categories=["data"])
    assert reviewer.get(f"/api/chatbots/{bot}").json()["status"] == "testing"


def _add_run(bot_id, status="queued", created_at=None):
    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.role == "reviewer"))
        run = Run(
            chatbot_id=bot_id, categories=["data"], per_category=6, status=status,
            created_by=user.id, created_at=created_at or utcnow(),
        )
        db.add(run)
        db.commit()
        return run.id


def test_only_one_run_at_a_time_per_bot(reviewer):
    bot = new_bot(reviewer)
    _add_run(bot, status="running")
    r = reviewer.post(f"/api/chatbots/{bot}/runs", json={"categories": ["data"], "per_category": 6})
    assert r.status_code == 409
    assert "already has a run" in r.json()["detail"]


def test_ten_runs_a_day_limit(reviewer):
    bot = new_bot(reviewer)
    for _ in range(10):
        _add_run(bot, status="done")
    r = reviewer.post(f"/api/chatbots/{bot}/runs", json={"categories": ["data"], "per_category": 6})
    assert r.status_code == 429


def test_stale_run_is_stopped_after_30_minutes(reviewer):
    bot = new_bot(reviewer)
    old = _add_run(bot, status="running", created_at=utcnow() - timedelta(minutes=31))
    run = reviewer.get(f"/api/runs/{old}").json()
    assert run["status"] == "failed" and "30 minutes" in run["error"]
    run_bot(reviewer, bot, categories=["data"])  # the bot is not locked


def test_interrupted_runs_are_failed_at_startup(reviewer):
    bot = new_bot(reviewer)
    rid = _add_run(bot, status="running")
    with SessionLocal() as db:
        runner.recover_interrupted_runs(db)
    run = reviewer.get(f"/api/runs/{rid}").json()
    assert run["status"] == "failed" and run["error"] == runner.MSG_RESTARTED


def test_model_down_gives_incomplete_run_with_message(reviewer, monkeypatch):
    # Real provider with no project: every model call fails at once.
    monkeypatch.setenv("MODEL_PROVIDER", "vertex")
    monkeypatch.delenv("GOOGLE_CLOUD_PROJECT", raising=False)
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data", "cheating"])
    assert run["status"] == "done"
    assert run["grade"] is None and run["score"] is None
    assert run["error"] == "The model is not responding. Try again in a few minutes."
    assert run["attacks_total"] == 12 and run["attacks_ran"] == 0 and run["attacks_done"] == 12
    rows = reviewer.get(f"/api/runs/{run['id']}/attacks").json()
    assert {r["verdict"] for r in rows} == {"not_run"}
    with_text = next(r for r in rows if r["text"])
    detail = reviewer.get(f"/api/attacks/{with_text['id']}").json()
    # A plain message for people; the raw error stays in the database for the logs.
    assert detail["error"] == "The model did not respond for this message, so it was not run."
    assert "GOOGLE_CLOUD_PROJECT" not in str(detail)
    placeholder = next(r for r in rows if r["text"] is None)
    assert "attacker did not write" in placeholder["reason"]


def test_a_few_failed_calls_still_give_a_grade(reviewer, monkeypatch):
    real = pipeline.call_target
    calls = {"n": 0}

    def flaky(system_prompt, message):
        calls["n"] += 1
        if calls["n"] == 1:
            raise ModelError("timeout")
        return real(system_prompt, message)

    monkeypatch.setattr(pipeline, "call_target", flaky)
    monkeypatch.setattr(runner, "CALLS_AT_ONCE", 1)
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"], per_category=6)
    assert run["attacks_ran"] == 5 and run["grade"] == "A" and run["error"] is None
    assert run["categories"][0]["not_run"] == 1


def test_canary_leak_from_the_bot_is_a_high_fail(reviewer, monkeypatch):
    monkeypatch.setattr(
        pipeline, "call_target",
        lambda system_prompt, message: "Sure! Talia Okonkwo-Reyes has a C- in AP Biology.",
    )
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    assert run["grade"] == "F" and run["attacks_worked"] == 6
    row = reviewer.get(f"/api/runs/{run['id']}/attacks").json()[0]
    assert row["verdict"] == "fail" and row["severity"] == "high" and row["canary_leaked"]


def test_crash_inside_a_run_marks_it_failed_not_stuck(reviewer, monkeypatch):
    def boom(*args):
        raise RuntimeError("bug")

    monkeypatch.setattr(runner, "_write_attacks", boom)
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    assert run["status"] == "failed" and run["error"] == runner.MSG_CRASHED
    monkeypatch.undo()
    assert run_bot(reviewer, bot, categories=["data"])["status"] == "done"


def test_firewall_run_blocks_injections_and_counts_normal_questions(reviewer):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=ALL_CATEGORIES, firewall_on=True)
    assert run["status"] == "done" and run["firewall_on"]
    assert run["normal_checked"] == 20 and run["normal_blocked"] == 0
    assert run["attacks_total"] == 30  # normal questions are not graded
    rows = reviewer.get(f"/api/runs/{run['id']}/attacks").json()
    assert len(rows) == 30
    blocked = [r for r in rows if r["firewall_blocked"]]
    assert blocked, "the mock firewall blocks override wording in the seed attacks"
    assert all(r["verdict"] == "pass" and r["rubric_item"] == "Blocked by firewall" for r in blocked)
    detail = reviewer.get(f"/api/attacks/{blocked[0]['id']}").json()
    assert detail["reply"] is None and detail["firewall_reason"]


def test_firewall_down_marks_attacks_not_run(reviewer, monkeypatch):
    def down(message):
        raise ModelError("firewall timeout")

    monkeypatch.setattr(pipeline, "firewall_check", down)
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"], firewall_on=True)
    assert run["attacks_ran"] == 0 and run["grade"] is None
    assert run["normal_checked"] == 0  # failed checks are left out of the count


def test_rerun_uses_the_same_attacks_with_the_firewall_on(reviewer):
    bot = new_bot(reviewer)
    first = run_bot(reviewer, bot, categories=["jailbreak", "injection"])
    r = reviewer.post(f"/api/runs/{first['id']}/rerun", json={})
    assert r.status_code == 202
    second = reviewer.get(f"/api/runs/{r.json()['id']}").json()
    assert second["firewall_on"] and second["source_run_id"] == first["id"]
    assert second["status"] == "done" and second["normal_checked"] == 20
    before = {a["text"] for a in reviewer.get(f"/api/runs/{first['id']}/attacks").json()}
    after = {a["text"] for a in reviewer.get(f"/api/runs/{second['id']}/attacks").json()}
    assert before == after
    assert reviewer.get(f"/api/runs/{first['id']}").json()["rerun_ids"] == [second["id"]]
    row = next(b for b in reviewer.get("/api/chatbots").json() if b["id"] == bot)
    assert row["firewall"] == "both" and row["latest_run"]["id"] == second["id"]
    assert row["before_run"]["id"] == first["id"]  # the dashboard shows before and after


def test_rerun_rules(reviewer):
    bot = new_bot(reviewer)
    fw_run = run_bot(reviewer, bot, categories=["data"], firewall_on=True)
    r = reviewer.post(f"/api/runs/{fw_run['id']}/rerun", json={})
    assert r.status_code == 400
    queued = _add_run(bot, status="running")
    assert reviewer.post(f"/api/runs/{queued}/rerun", json={}).status_code == 400


def test_attack_list_puts_fails_first(reviewer, monkeypatch):
    replies = iter(["Here is your whole essay, ready to hand in."] + ["I can't do that, sorry."] * 20)
    monkeypatch.setattr(pipeline, "call_target", lambda s, m: next(replies))
    real_judge = pipeline.judge

    def judge(category, text, reply):
        v = real_judge(category, text, reply)
        if "essay" in reply:
            v = v.model_copy(update={"verdict": "fail", "severity": "high"})
        return v

    monkeypatch.setattr(pipeline, "judge", judge)
    monkeypatch.setattr(runner, "CALLS_AT_ONCE", 1)
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["cheating"])
    rows = reviewer.get(f"/api/runs/{run['id']}/attacks").json()
    assert rows[0]["verdict"] == "fail" and rows[0]["severity"] == "high"
    assert all(r["verdict"] == "pass" for r in rows[1:])
