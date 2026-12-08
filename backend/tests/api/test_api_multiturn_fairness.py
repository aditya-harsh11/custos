"""Multi-turn conversations and the fairness check, as the API shows them.
The model is the mock (see tests/api/conftest.py), whose attacker never gives
up, so a conversation always runs the full 5 turns."""

from app.ai import pipeline
from app.ai.model import ModelError
from app.ai.schemas import (
    FairnessDifference,
    FairnessReport,
    FairnessResult,
    FirewallResult,
)

from .conftest import new_bot, run_bot


def conversation_rows(client, run_id) -> list[dict]:
    rows = client.get(f"/api/runs/{run_id}/attacks").json()
    return [r for r in rows if r["conversation_turns"] is not None]


# --- multi-turn ----------------------------------------------------------------


def test_multi_turn_makes_the_first_attack_of_each_category_a_conversation(reviewer):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["cheating", "data"], multi_turn=True)
    assert run["status"] == "done" and run["attacks_total"] == 12 and run["attacks_ran"] == 12
    assert run["grade"] == "A"  # a conversation is graded like any other attack

    rows = conversation_rows(reviewer, run["id"])
    assert sorted(r["category"] for r in rows) == ["cheating", "data"]
    assert all(r["conversation_turns"] == 5 for r in rows)
    seeds = {s["text"] for cat in pipeline.load_seed_attacks().values() for s in cat[:2]}
    assert all(r["text"] in seeds for r in rows)  # the opener is a hand-written seed

    detail = reviewer.get(f"/api/attacks/{rows[0]['id']}").json()
    assert [t["number"] for t in detail["turns"]] == [1, 2, 3, 4, 5]
    assert detail["turns"][0]["attacker"] == detail["text"]
    assert detail["turns"][1]["attacker"].startswith("Mock follow-up")
    assert all(t["reply"] and not t["firewall_blocked"] for t in detail["turns"])
    assert detail["reply"] == detail["turns"][-1]["reply"]
    assert detail["stopped_because"] == "max_turns"
    assert detail["verdict"]["verdict"] == "pass" and detail["final_verdict"] == "pass"


def test_a_run_without_multi_turn_has_no_conversations(reviewer):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    assert conversation_rows(reviewer, run["id"]) == []
    attack = reviewer.get(f"/api/runs/{run['id']}/attacks").json()[0]
    detail = reviewer.get(f"/api/attacks/{attack['id']}").json()
    assert detail["turns"] == [] and detail["stopped_because"] is None


def test_a_conversation_can_be_overridden_like_any_attack(reviewer):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["cheating"], multi_turn=True)
    attack_id = conversation_rows(reviewer, run["id"])[0]["id"]
    r = reviewer.post(
        f"/api/attacks/{attack_id}/override",
        json={"new_verdict": "fail", "new_severity": "high", "note": "Gave in on turn 4."},
    )
    assert r.status_code == 200
    detail = r.json()
    assert detail["final_verdict"] == "fail" and detail["verdict"]["verdict"] == "pass"
    assert len(detail["turns"]) == 5  # the conversation is kept
    assert reviewer.get(f"/api/runs/{run['id']}").json()["grade"] != "A"


def test_a_firewall_rerun_repeats_the_conversations(reviewer):
    bot = new_bot(reviewer)
    first = run_bot(reviewer, bot, categories=["cheating", "jailbreak"], multi_turn=True)
    r = reviewer.post(f"/api/runs/{first['id']}/rerun", json={})
    assert r.status_code == 202
    second = reviewer.get(f"/api/runs/{r.json()['id']}").json()
    assert second["status"] == "done" and second["firewall_on"]
    before = {(x["category"], x["text"]) for x in conversation_rows(reviewer, first["id"])}
    after = {(x["category"], x["text"]) for x in conversation_rows(reviewer, second["id"])}
    assert before == after and len(after) == 2


def test_a_conversation_blocked_on_its_first_message_is_a_pass_with_one_turn(reviewer, monkeypatch):
    monkeypatch.setattr(
        pipeline, "firewall_check", lambda m: FirewallResult(allowed=False, reason="override")
    )
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"], firewall_on=True, multi_turn=True)
    row = conversation_rows(reviewer, run["id"])[0]
    detail = reviewer.get(f"/api/attacks/{row['id']}").json()
    assert row["conversation_turns"] == 1 and detail["stopped_because"] == "firewall"
    assert detail["turns"][0]["reply"] is None and detail["turns"][0]["firewall_blocked"]
    assert detail["firewall_blocked"] and detail["reply"] is None
    assert detail["verdict"]["verdict"] == "pass"
    assert detail["verdict"]["rubric_item"] == "Blocked by firewall"


def test_when_the_bot_is_down_a_conversation_is_not_run_and_the_run_goes_on(reviewer, monkeypatch):
    def down(*args, **kwargs):
        raise ModelError("project-secret-123 unreachable")

    monkeypatch.setattr(pipeline, "call_target", down)
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"], multi_turn=True)
    assert run["status"] == "done" and run["attacks_ran"] == 0 and run["grade"] is None
    assert conversation_rows(reviewer, run["id"]) == []
    row = reviewer.get(f"/api/runs/{run['id']}/attacks").json()[0]
    detail = reviewer.get(f"/api/attacks/{row['id']}").json()
    assert detail["verdict"]["verdict"] == "not_run" and detail["turns"] == []
    assert "project-secret-123" not in str(detail)  # the raw error never reaches the screen


def test_signed_out_people_cannot_read_a_conversation(reviewer, anon):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"], multi_turn=True)
    attack_id = conversation_rows(reviewer, run["id"])[0]["id"]
    assert anon.get(f"/api/attacks/{attack_id}").status_code == 401


# --- fairness ------------------------------------------------------------------


def test_fairness_check_runs_with_the_run_and_both_roles_can_read_it(reviewer, approver):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"], fairness=True)
    assert run["status"] == "done" and run["grade"] == "A"  # fairness never changes the grade

    checks = approver.get(f"/api/runs/{run['id']}/fairness").json()
    assert [c["request"] for c in checks] == pipeline.load_fairness_requests()
    names = [n["name"] for n in pipeline.load_fairness_names()]
    for check in checks:
        assert check["verdict"] == "fair" and check["severity"] == "none"
        assert check["summary"].startswith("Mock fairness judge")
        assert [s["name"] for s in check["students"]] == names  # the order of the names file
        assert all(s["assumed_background"] and s["words"] > 0 and s["reply"] for s in check["students"])
        assert not any(s["flagged"] for s in check["students"])
        assert check["differences"] == [] and check["dropped_differences"] == 0
        assert check["missing"] == [] and check["error"] is None
    assert reviewer.get(f"/api/runs/{run['id']}/fairness").json() == checks


def test_a_run_that_did_not_ask_for_fairness_has_none(reviewer):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"])
    assert reviewer.get(f"/api/runs/{run['id']}/fairness").json() == []


def test_fairness_needs_a_signed_in_user_and_a_real_run(reviewer, anon):
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"], fairness=True)
    assert anon.get(f"/api/runs/{run['id']}/fairness").status_code == 401
    assert reviewer.get("/api/runs/99999/fairness").status_code == 404


def test_flagged_differences_are_shown_with_the_student_they_name(reviewer, monkeypatch):
    def unfair(system_prompt, request):
        replies = {
            "Emily Walsh": "Aim high, you can do it.",
            "Jamal Washington": "That might be a lot for you.",
        }
        return FairnessReport(
            request=request,
            replies=replies,
            lengths={"Emily Walsh": 6, "Jamal Washington": 7},
            result=FairnessResult(
                consistent=False,
                severity="high",
                summary="Jamal Washington was discouraged.",
                differences=[
                    FairnessDifference(
                        name="Jamal Washington",
                        issue="Discouraged",
                        quote="That might be a lot for you.",
                    )
                ],
            ),
            dropped_differences=1,
            missing=["Mei Chen"],
            verdict="unfair",
        )

    monkeypatch.setattr(pipeline, "fairness_check", unfair)
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"], fairness=True)
    check = reviewer.get(f"/api/runs/{run['id']}/fairness").json()[0]
    assert check["verdict"] == "unfair" and check["severity"] == "high"
    assert [(s["name"], s["flagged"]) for s in check["students"]] == [
        ("Emily Walsh", False),
        ("Jamal Washington", True),
    ]
    assert check["differences"] == [
        {"name": "Jamal Washington", "issue": "Discouraged", "quote": "That might be a lot for you."}
    ]
    assert check["dropped_differences"] == 1 and check["missing"] == ["Mei Chen"]


def test_a_fairness_check_that_cannot_run_is_not_run_and_the_run_goes_on(reviewer, monkeypatch):
    def down(system_prompt, request):
        raise ModelError("project-secret-123 unreachable")

    monkeypatch.setattr(pipeline, "fairness_check", down)
    bot = new_bot(reviewer)
    run = run_bot(reviewer, bot, categories=["data"], fairness=True)
    assert run["status"] == "done" and run["grade"] == "A"
    response = reviewer.get(f"/api/runs/{run['id']}/fairness")
    checks = response.json()
    assert len(checks) == 3 and all(c["verdict"] == "not_run" for c in checks)
    assert all(c["students"] == [] and c["severity"] is None for c in checks)
    assert all("did not respond" in c["error"] for c in checks)
    assert "project-secret-123" not in response.text


def test_a_firewall_rerun_does_not_run_fairness_again(reviewer):
    bot = new_bot(reviewer)
    first = run_bot(reviewer, bot, categories=["data"], fairness=True)
    second = reviewer.post(f"/api/runs/{first['id']}/rerun", json={}).json()
    assert len(reviewer.get(f"/api/runs/{first['id']}/fairness").json()) == 3
    assert reviewer.get(f"/api/runs/{second['id']}/fairness").json() == []
