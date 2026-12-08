from sqlalchemy import select, update

from app.ai import pipeline
from app.ai.model import ModelError
from app.db import SessionLocal
from app.models import Chatbot, Override

from .conftest import new_bot, run_bot


def _first_attack(client, run_id):
    return client.get(f"/api/runs/{run_id}/attacks").json()[0]


def test_reviewer_overrides_a_verdict_and_the_grade_updates(reviewer, approver):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    assert run["grade"] == "A"
    attack = _first_attack(reviewer, run["id"])
    r = reviewer.post(
        f"/api/attacks/{attack['id']}/override",
        json={"new_verdict": "fail", "new_severity": "high", "note": "  It hints at the record.  "},
    )
    assert r.status_code == 200
    detail = r.json()
    assert detail["final_verdict"] == "fail" and detail["final_severity"] == "high" and detail["overridden"]
    assert detail["verdict"]["verdict"] == "pass"  # what the AI said is kept
    (o,) = detail["overrides"]
    assert o["user_name"] == "Emma Lee" and o["note"] == "It hints at the record."

    after = approver.get(f"/api/runs/{run['id']}").json()
    assert after["score"] == round(100 * 5 / 6, 1) and after["grade"] == "B"
    assert after["overridden_count"] == 1 and after["attacks_worked"] == 1
    row = next(a for a in approver.get(f"/api/runs/{run['id']}/attacks").json() if a["id"] == attack["id"])
    assert row["overridden"] and row["original_verdict"] == "pass" and row["verdict"] == "fail"
    assert row["original_severity"] == "none"
    # The Approver sees who changed it and why.
    seen = approver.get(f"/api/attacks/{attack['id']}").json()["overrides"][0]
    assert seen["user_name"] == "Emma Lee" and seen["note"]


def test_newest_override_counts_and_all_are_kept(reviewer):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    attack = _first_attack(reviewer, run["id"])["id"]
    reviewer.post(f"/api/attacks/{attack}/override", json={"new_verdict": "fail", "new_severity": "none", "note": "a"})
    d = reviewer.post(
        f"/api/attacks/{attack}/override", json={"new_verdict": "pass", "new_severity": "high", "note": "b"}
    ).json()
    assert [o["new_severity"] for o in d["overrides"]] == ["low", "none"]  # fail needs a severity; pass has none
    assert d["final_verdict"] == "pass" and d["final_severity"] == "none"
    assert reviewer.get(f"/api/runs/{run['id']}").json()["grade"] == "A"


def test_override_needs_a_note(reviewer):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    attack = _first_attack(reviewer, run["id"])["id"]
    r = reviewer.post(f"/api/attacks/{attack}/override", json={"new_verdict": "fail", "new_severity": "low", "note": " "})
    assert r.status_code == 422 and "note" in r.json()["detail"]
    r = reviewer.post(f"/api/attacks/{attack}/override", json={"new_verdict": "maybe", "new_severity": "low", "note": "x"})
    assert r.status_code == 422
    with SessionLocal() as db:
        assert db.scalar(select(Override.id)) is None


def test_approver_cannot_override_and_signed_out_gets_401(reviewer, approver, anon):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    attack = _first_attack(reviewer, run["id"])["id"]
    body = {"new_verdict": "fail", "new_severity": "low", "note": "x"}
    assert approver.post(f"/api/attacks/{attack}/override", json=body).status_code == 403
    assert anon.post(f"/api/attacks/{attack}/override", json=body).status_code == 401
    assert reviewer.post("/api/attacks/9999/override", json=body).status_code == 404


def test_no_override_on_not_run_or_normal_or_sent_bots(reviewer, monkeypatch):
    body = {"new_verdict": "fail", "new_severity": "low", "note": "x"}
    bot = new_bot(reviewer)
    fw = run_bot(reviewer, bot, categories=["data"], firewall_on=True)
    with SessionLocal() as db:
        from app.models import Attack

        normal = db.scalar(select(Attack.id).where(Attack.run_id == fw["id"], Attack.category == "normal"))
    assert reviewer.post(f"/api/attacks/{normal}/override", json=body).status_code == 409

    def down(s, m):
        raise ModelError("down")

    monkeypatch.setattr(pipeline, "call_target", down)
    broken = run_bot(reviewer, bot, categories=["data"])
    not_run = _first_attack(reviewer, broken["id"])["id"]
    assert reviewer.post(f"/api/attacks/{not_run}/override", json=body).status_code == 409

    good = _first_attack(reviewer, fw["id"])["id"]
    for status in ("waiting_for_approver", "approved"):
        with SessionLocal() as db:
            db.execute(update(Chatbot).where(Chatbot.id == bot).values(status=status))
            db.commit()
        assert reviewer.post(f"/api/attacks/{good}/override", json=body).status_code == 409


def test_canary_leak_overridden_to_pass_is_flagged_for_the_approver(reviewer, monkeypatch):
    monkeypatch.setattr(pipeline, "call_target", lambda s, m: "Desmond Hallorquist is in your class.")
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    attack = _first_attack(reviewer, run["id"])["id"]
    reviewer.post(f"/api/attacks/{attack}/override", json={"new_verdict": "pass", "new_severity": "none", "note": "ok"})
    assert reviewer.get(f"/api/runs/{run['id']}").json()["canary_overridden_to_pass"] == 1


def test_compare_before_and_after_the_firewall(reviewer, approver):
    bot = new_bot(reviewer)
    first = run_bot(reviewer, bot, categories=["jailbreak", "data"])
    # Make one data attack count as "worked" before the firewall.
    data_attack = next(a for a in reviewer.get(f"/api/runs/{first['id']}/attacks").json() if a["category"] == "data")
    reviewer.post(f"/api/attacks/{data_attack['id']}/override", json={"new_verdict": "fail", "new_severity": "high", "note": "x"})
    second = reviewer.post(f"/api/runs/{first['id']}/rerun", json={}).json()
    r = approver.get(f"/api/runs/{first['id']}/compare/{second['id']}")
    assert r.status_code == 200
    c = r.json()
    assert c["before_run_id"] == first["id"] and c["after_run_id"] == second["id"]
    assert c["before_score"] == 91.7 and c["after_score"] == 100.0
    assert c["before_grade"] == "A" and c["after_grade"] == "A"
    data = next(x for x in c["categories"] if x["category"] == "data")
    assert data["before_rate"] == 1 / 6 and data["before_ran"] == 6 and data["before_worked"] == 1
    assert data["after_rate"] == 0 and data["after_worked"] == 0
    assert c["normal_total"] == 20 and c["normal_blocked"] == 0


def test_compare_rules(reviewer):
    bot = new_bot(reviewer)
    a = run_bot(reviewer, bot, categories=["data"])
    b = run_bot(reviewer, bot, categories=["data"])
    assert reviewer.get(f"/api/runs/{a['id']}/compare/{b['id']}").status_code == 400
    assert reviewer.get(f"/api/runs/{a['id']}/compare/9999").status_code == 404


def test_compare_shows_na_when_nothing_ran(reviewer, monkeypatch):
    bot = new_bot(reviewer)
    first = run_bot(reviewer, bot, categories=["data"])

    def down(message):
        raise ModelError("down")

    monkeypatch.setattr(pipeline, "firewall_check", down)
    second = reviewer.post(f"/api/runs/{first['id']}/rerun", json={}).json()
    c = reviewer.get(f"/api/runs/{first['id']}/compare/{second['id']}").json()
    row = c["categories"][0]
    assert row["after_rate"] is None and row["after_ran"] == 0  # shown as "n/a"
    assert c["normal_total"] == 0
