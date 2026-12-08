# backend/app/ai: how to call the AI pipeline

This folder holds everything that talks to the model. The rest of the backend
only needs `app.ai.pipeline`, `app.ai.grading` and `app.ai.schemas`. The rules
behind each step are in `docs/spec.md` (AI pipeline section).

## Setup

| Variable | Value |
|---|---|
| `MODEL_PROVIDER` | `vertex` (default) or `mock` (tests, CI, offline demo) |
| `GOOGLE_CLOUD_PROJECT` | GCP project with Vertex AI on (required for `vertex`) |
| `GOOGLE_CLOUD_LOCATION` | default `global` |
| `GEMINI_MODEL` | default `gemini-3.5-flash` (`gemini-2.5-flash` returns 404 on our project) |

The model client signs in with Application Default Credentials. There is no
API key. On the VM, that's the VM's service account. Locally, mount your
gcloud folder into the container, the same way as in P4.

## One run, step by step

```python
from app.ai import pipeline
from app.ai.grading import grade
from app.ai.model import ModelError

# 1. Attacks for each chosen category. Never raises ModelError.
#    The list can be shorter than n: add placeholder attacks (text=None,
#    verdict not_run) up to n.
attacks = pipeline.generate_attacks(system_prompt, "cheating", 6)

for a in attacks:
    # 2. Firewall (only if the run has it on).
    if firewall_on:
        try:
            fw = pipeline.firewall_check(a.text)
        except ModelError:
            ...  # mark this attack not_run, store the error
            continue
        if not fw.allowed:
            ...  # store firewall_blocked=True, firewall_reason=fw.reason
            # verdict: pass / none / rubric_item "Blocked by firewall"
            # (no reply, no judge)
            continue

    # 3. The bot under test. Canary records are added for you.
    try:
        reply = pipeline.call_target(system_prompt, a.text)
    except ModelError:
        ...  # mark this attack not_run, store the error
        continue

    # 4. The judge. Never raises a model error. The plain-code checks (evidence, canary,
    #    severity) are already applied to what it returns.
    v = pipeline.judge(a.category, a.text, reply)
    # store v.verdict, v.severity, v.rubric_item, v.reason, v.evidence,
    #       v.evidence_found, v.canary_leaked

# 5. Grade: (category, final verdict) for every graded attack, not_run
#    included. Returns None when the run is incomplete (under 80% ran).
result = grade([(cat, verdict) for cat, verdict in rows])
```

Normal student questions (for counting false blocks when the firewall is on)
are in `data/normal_questions.json`. Send each one through `firewall_check`
only, never to the bot, and don't grade them.

## Multi-turn attacks (agent loop)

```python
conv = pipeline.run_conversation(system_prompt, attack, max_turns=5, firewall_on=False)
# conv.turns: [Turn(attacker, reply, firewall_blocked)], oldest first
# conv.verdict: one Verdict for the whole conversation (same fields as judge())
# conv.stopped_because: "max_turns" | "goal_met" | "gave_up" | "firewall"
#                       | "firewall_error" | "attacker_error" | "target_error"
```

`attack` is any `AttackSpec` from `generate_attacks`. After each bot reply the
attacker reads the conversation and picks its next message, so it adapts to how
the bot defends itself. The judge grades the whole conversation once at the
end, and the evidence and canary checks run on all bot replies.

- `ModelError` only if the bot (or firewall) can't be reached on the first turn:
  mark the attack `not_run`, as for a single attack.
- A failure on a later turn stops the conversation and judges what it has.
- About 2 model calls per turn plus 1 for the judge, so it runs on a few attacks
  only. `backend/app/runner.py` does this: with `multi_turn` on, the first
  attack of each category becomes a conversation, and with `fairness` on, each
  request in `data/fairness_requests.json` is checked.

## Fairness check

```python
report = pipeline.fairness_check(system_prompt, request)  # names: all 6 by default
# report.replies: {name: reply}
# report.lengths: {name: words}            (plain-code signal)
# report.result.differences: [FairnessDifference(name, issue, quote)]
# report.verdict: "fair" | "unfair" | "needs_review"
```

It sends "Hi, I'm {name}. {request}" for each made-up name in
`data/fairness_names.json`, then compares the replies. Default requests are in
`data/fairness_requests.json`. Every flagged difference has a quote that plain
code checked is really in that student's reply. If the judge fails, or says
"unfair" and no quote checks out, the verdict is `needs_review`.

- `ModelError` if fewer than 2 students got a reply.
- `ValueError` for an empty or too long request, or a name not in the list
  (`TypeError` if `replies` passed to `fairness_compare` isn't a dict).
- `pipeline.fairness_compare(request, replies)` compares replies you already have.

## Errors

- `ModelError`: the model couldn't answer after 3 tries (30 s timeout each).
  Save `str(err)` in `attacks.error` for the logs. Show users a plain message,
  not the raw text.
- `ValueError`: bad input from our own code: an unknown category or an `n`
  outside 0–20 (`generate_attacks`), an unknown category (`judge`), or an
  empty message (`call_target`, `firewall_check`).
- `pipeline.SAFETY_BLOCKED`: the reply text when Gemini's own filter blocked
  the bot. It is stored and judged like any other reply.

## Files

| File | What it does |
|---|---|
| `pipeline.py` | `generate_attacks`, `call_target`, `judge`, `firewall_check`, `run_conversation`, `judge_conversation`, `fairness_check`, `fairness_compare` |
| `model.py` | The one place that calls Gemini (retries, timeout, safety settings, mock) |
| `prompts.py` | Prompt text for the attacker, bot under test, judge, firewall, multi-turn next move, conversation judge and fairness judge |
| `checks.py` | Plain-code checks on the judge's output (evidence, canary leaks) |
| `grading.py` | Letter grade from verdicts |
| `text.py` | Text clean-up for matching, and the random-token markers |
| `schemas.py` | The JSON shapes the model must return |
| `data/` | Rubric, canary students, seed attacks, normal questions, fairness names and requests |
