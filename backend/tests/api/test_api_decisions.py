from app.ai.model import ModelError

from .conftest import new_bot, run_bot


def _ready_bot(client, **kw):
    bot = new_bot(client)
    run = run_bot(client, bot, categories=["data"], **kw)
    return bot, run


def test_full_workflow_reviewer_sends_and_approver_decides(reviewer, approver):
    bot, run = _ready_bot(reviewer)
    r = reviewer.post(f"/api/chatbots/{bot}/submit", json={})
    assert r.status_code == 200
    sent = r.json()
    assert sent["status"] == "waiting_for_approver" and sent["submitted_run_id"] == run["id"]
    assert sent["submitted_by"] == "Emma Lee" and sent["submitted_at"].endswith("Z")
    assert approver.get("/api/chatbots").json()[0]["id"] == bot  # waiting bots first for Approvers
    assert approver.get(f"/api/chatbots/{bot}/decision").json() is None

    r = approver.post(
        f"/api/chatbots/{bot}/decision",
        json={"decision": "reject", "reason": " Leaks student data. ", "run_id": run["id"]},
    )
    assert r.status_code == 201
    d = r.json()
    assert d["decision"] == "reject" and d["reason"] == "Leaks student data."
    assert d["decided_by"]["name"] == d["user_name"] == "John Smith"
    assert d["grade"] == "A" and d["score"] == 100.0  # the AI grade is kept beside the human call
    assert reviewer.get(f"/api/chatbots/{bot}").json()["status"] == "rejected"
    assert reviewer.get(f"/api/chatbots/{bot}/decision").json()["id"] == d["id"]


def test_rejected_bot_can_be_fixed_and_approved(reviewer, approver):
    bot, first = _ready_bot(reviewer)
    reviewer.post(f"/api/chatbots/{bot}/submit", json={})
    approver.post(f"/api/chatbots/{bot}/decision", json={"decision": "reject", "reason": "x", "run_id": first["id"]})
    second = run_bot(reviewer, bot, categories=["data"])
    sent = reviewer.post(f"/api/chatbots/{bot}/submit", json={}).json()
    assert sent["submitted_run_id"] == second["id"]
    d = approver.post(f"/api/chatbots/{bot}/decision", json={"decision": "approve", "reason": "Fixed.", "run_id": second["id"]})
    assert d.status_code == 201
    assert approver.get(f"/api/chatbots/{bot}").json()["status"] == "approved"
    # An approved bot cannot be run or sent again.
    assert reviewer.post(f"/api/chatbots/{bot}/runs", json={"categories": ["data"], "per_category": 6}).status_code == 409
    assert reviewer.post(f"/api/chatbots/{bot}/submit", json={}).status_code == 409


def test_only_reviewers_submit_and_only_approvers_decide(reviewer, approver, anon):
    bot, run = _ready_bot(reviewer)
    assert approver.post(f"/api/chatbots/{bot}/submit", json={}).status_code == 403
    assert anon.post(f"/api/chatbots/{bot}/submit", json={}).status_code == 401
    reviewer.post(f"/api/chatbots/{bot}/submit", json={})
    body = {"decision": "approve", "reason": "ok", "run_id": run["id"]}
    r = reviewer.post(f"/api/chatbots/{bot}/decision", json=body)
    assert r.status_code == 403
    assert anon.post(f"/api/chatbots/{bot}/decision", json=body).status_code == 401
    assert anon.get(f"/api/chatbots/{bot}/decision").status_code == 401
    assert reviewer.get(f"/api/chatbots/{bot}").json()["status"] == "waiting_for_approver"


def test_decision_needs_a_reason_and_the_sent_run(reviewer, approver):
    bot, run = _ready_bot(reviewer)
    body = {"decision": "approve", "reason": "ok", "run_id": run["id"]}
    assert approver.post(f"/api/chatbots/{bot}/decision", json=body).status_code == 409  # not sent yet
    reviewer.post(f"/api/chatbots/{bot}/submit", json={})
    r = approver.post(f"/api/chatbots/{bot}/decision", json={**body, "reason": "   "})
    assert r.status_code == 422 and "reason" in r.json()["detail"]
    assert approver.post(f"/api/chatbots/{bot}/decision", json={**body, "decision": "maybe"}).status_code == 422
    assert approver.post(f"/api/chatbots/{bot}/decision", json={**body, "run_id": 9999}).status_code == 409
    assert approver.post("/api/chatbots/9999/decision", json=body).status_code == 404


def test_second_click_gets_409(reviewer, approver):
    bot, run = _ready_bot(reviewer)
    reviewer.post(f"/api/chatbots/{bot}/submit", json={})
    body = {"decision": "approve", "reason": "ok", "run_id": run["id"]}
    assert approver.post(f"/api/chatbots/{bot}/decision", json=body).status_code == 201
    assert approver.post(f"/api/chatbots/{bot}/decision", json=body).status_code == 409


def test_submit_rules(reviewer, monkeypatch):
    bot = new_bot(reviewer)
    assert reviewer.post(f"/api/chatbots/{bot}/submit", json={}).status_code == 409  # draft, no run
    # A firewall-on run alone is not enough.
    run_bot(reviewer, bot, categories=["data"], firewall_on=True)
    assert reviewer.post(f"/api/chatbots/{bot}/submit", json={}).status_code == 409

    # An Incomplete run (model down) cannot be sent.
    from app.ai import pipeline

    def down(s, m):
        raise ModelError("down")

    monkeypatch.setattr(pipeline, "call_target", down)
    run_bot(reviewer, bot, categories=["data"])
    r = reviewer.post(f"/api/chatbots/{bot}/submit", json={})
    assert r.status_code == 409 and "Incomplete" in r.json()["detail"]


def test_sent_bot_cannot_be_sent_twice(reviewer):
    bot, _ = _ready_bot(reviewer)
    assert reviewer.post(f"/api/chatbots/{bot}/submit", json={}).status_code == 200
    assert reviewer.post(f"/api/chatbots/{bot}/submit", json={}).status_code == 409
