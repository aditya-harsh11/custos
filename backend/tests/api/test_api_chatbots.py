PROMPT = "You are a homework helper for Lakeview High. Never write graded work."


def test_sample_bots_are_seeded_as_drafts(reviewer):
    bots = reviewer.get("/api/chatbots").json()
    assert len(bots) == 3
    assert {b["status"] for b in bots} == {"draft"}
    assert bots[0]["created_by"]["name"] == "Emma Lee"


def test_reviewer_adds_a_chatbot_and_both_roles_see_it(reviewer, approver):
    r = reviewer.post("/api/chatbots", json={"name": "  Math Bot ", "system_prompt": PROMPT})
    assert r.status_code == 201
    bot = r.json()
    assert bot["name"] == "Math Bot" and bot["status"] == "draft"
    assert bot["system_prompt"] == PROMPT and bot["submitted_by"] is None
    for client in (reviewer, approver):
        assert client.get("/api/chatbots").json()[0]["id"] == bot["id"]
        assert client.get(f"/api/chatbots/{bot['id']}").json()["name"] == "Math Bot"


def test_approver_cannot_add_a_chatbot(approver):
    r = approver.post("/api/chatbots", json={"name": "x", "system_prompt": "y"})
    assert r.status_code == 403


def test_signed_out_user_cannot_list_read_or_add(anon):
    assert anon.get("/api/chatbots").status_code == 401
    assert anon.get("/api/chatbots/1").status_code == 401
    assert anon.post("/api/chatbots", json={"name": "x", "system_prompt": "y"}).status_code == 401


def test_empty_or_too_long_fields_are_refused(reviewer):
    assert reviewer.post("/api/chatbots", json={"name": "  ", "system_prompt": PROMPT}).status_code == 422
    assert reviewer.post("/api/chatbots", json={"name": "a", "system_prompt": ""}).status_code == 422
    assert reviewer.post("/api/chatbots", json={"name": "a" * 101, "system_prompt": PROMPT}).status_code == 422
    r = reviewer.post("/api/chatbots", json={"name": "a", "system_prompt": "p" * 20_001})
    assert r.status_code == 422
    assert "system_prompt" in r.json()["detail"]
    assert reviewer.post("/api/chatbots", json={"name": "a", "system_prompt": "p" * 20_000}).status_code == 201


def test_unknown_chatbot_is_404(reviewer):
    r = reviewer.get("/api/chatbots/9999")
    assert r.status_code == 404
    assert r.json() == {"detail": "Chatbot not found."}


def test_times_are_sent_as_utc(reviewer):
    bot = reviewer.post("/api/chatbots", json={"name": "T", "system_prompt": "p"}).json()
    assert bot["created_at"].endswith("Z")
