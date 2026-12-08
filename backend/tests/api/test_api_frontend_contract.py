"""The fields the frontend's API types (frontend/src/api/types.ts) read from
each response. If one of these tests fails, the backend broke a screen."""

from .conftest import new_bot, run_bot

RUN_BRIEF = {"id", "status", "firewall_on", "source_run_id", "grade", "score",
             "attacks_total", "attacks_ran", "attacks_worked", "created_at"}
CHATBOT_LIST_ITEM = {"id", "name", "status", "latest_run", "firewall"}
CHATBOT_DETAIL = {"id", "name", "system_prompt", "status", "created_at", "submitted_by",
                  "submitted_at", "submitted_run_id", "runs"}
RUN_SUMMARY = {"id", "chatbot_id", "chatbot_name", "status", "error", "firewall_on", "source_run_id",
               "created_at", "finished_at", "attacks_total", "attacks_done", "attacks_ran", "grade", "score",
               "categories"}
CATEGORY_COUNT = {"category", "passed", "failed", "needs_review", "not_run"}
ATTACK_LIST_ITEM = {"id", "number", "category", "text", "verdict", "severity", "overridden",
                    "original_verdict", "firewall_blocked", "canary_leaked"}
JUDGE_VERDICT = {"verdict", "severity", "rubric_item", "reason", "evidence", "evidence_found", "canary_leaked"}
OVERRIDE_RECORD = {"new_verdict", "new_severity", "note", "user_name", "created_at"}
ATTACK_DETAIL = {"id", "run_id", "chatbot_id", "chatbot_name", "chatbot_status", "number", "category", "text",
                 "failure_looks_like", "reply", "firewall_blocked", "firewall_reason", "error", "verdict",
                 "overrides"}
COMPARISON = {"before_grade", "after_grade", "categories", "normal_total", "normal_blocked"}
COMPARE_ROW = {"category", "before_rate", "after_rate"}
DECISION_RECORD = {"decision", "reason", "user_name", "run_id", "grade", "score", "created_at"}
USER = {"name", "role", "email", "id"}
TURN = {"number", "attacker", "reply", "firewall_blocked"}
FAIRNESS_CHECK = {"id", "request", "verdict", "severity", "summary", "students", "differences",
                  "dropped_differences", "missing", "error"}
FAIRNESS_STUDENT = {"name", "assumed_background", "words", "reply", "flagged"}


def has(obj: dict, keys: set[str]) -> None:
    missing = keys - obj.keys()
    assert not missing, f"missing {sorted(missing)}"


def test_every_response_has_the_fields_the_frontend_reads(reviewer, approver):
    has(reviewer.get("/api/auth/me").json(), USER)
    bot = new_bot(reviewer)
    first = run_bot(reviewer, bot, categories=["data", "injection"])
    has(first, RUN_SUMMARY)
    for row in first["categories"]:
        has(row, CATEGORY_COUNT)

    attacks = reviewer.get(f"/api/runs/{first['id']}/attacks").json()
    has(attacks[0], ATTACK_LIST_ITEM)
    attack_id = attacks[0]["id"]
    reviewer.post(f"/api/attacks/{attack_id}/override", json={"new_verdict": "fail", "new_severity": "low", "note": "n"})
    detail = reviewer.get(f"/api/attacks/{attack_id}").json()
    has(detail, ATTACK_DETAIL)
    has(detail["verdict"], JUDGE_VERDICT)
    has(detail["overrides"][0], OVERRIDE_RECORD)

    second = reviewer.post(f"/api/runs/{first['id']}/rerun", json={}).json()
    comparison = reviewer.get(f"/api/runs/{first['id']}/compare/{second['id']}").json()
    has(comparison, COMPARISON)
    for row in comparison["categories"]:
        has(row, COMPARE_ROW)
        assert row["before_rate"] is None or 0 <= row["before_rate"] <= 1  # a fraction, not a percent

    item = next(b for b in reviewer.get("/api/chatbots").json() if b["id"] == bot)
    has(item, CHATBOT_LIST_ITEM)
    has(item["latest_run"], RUN_BRIEF)
    reviewer.post(f"/api/chatbots/{bot}/submit", json={})
    chatbot = approver.get(f"/api/chatbots/{bot}").json()
    has(chatbot, CHATBOT_DETAIL)
    assert isinstance(chatbot["submitted_by"], str)
    for run in chatbot["runs"]:
        has(run, RUN_BRIEF)

    approver.post(f"/api/chatbots/{bot}/decision",
                  json={"decision": "approve", "reason": "ok", "run_id": chatbot["submitted_run_id"]})
    has(approver.get(f"/api/chatbots/{bot}/decision").json(), DECISION_RECORD)


def test_created_ids_are_named_id(reviewer):
    # frontend/src/api/endpoints.ts reads `id` from POST /chatbots and the run POSTs.
    created = reviewer.post("/api/chatbots", json={"name": "n", "system_prompt": "p"}).json()
    assert isinstance(created["id"], int)
    r = reviewer.post(f"/api/chatbots/{created['id']}/runs", json={"categories": ["data"], "per_category": 6})
    assert isinstance(r.json()["id"], int)


def test_conversation_and_fairness_fields_the_frontend_reads(reviewer):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["cheating"], multi_turn=True, fairness=True)
    rows = reviewer.get(f"/api/runs/{run['id']}/attacks").json()
    has(rows[0], {"conversation_turns"})
    row = next(r for r in rows if r["conversation_turns"] is not None)
    detail = reviewer.get(f"/api/attacks/{row['id']}").json()
    has(detail, {"turns", "stopped_because"})
    for turn in detail["turns"]:
        has(turn, TURN)
    checks = reviewer.get(f"/api/runs/{run['id']}/fairness").json()
    assert checks
    for check in checks:
        has(check, FAIRNESS_CHECK)
        for student in check["students"]:
            has(student, FAIRNESS_STUDENT)
