# Evaluation

The evaluation set for the AI part of Custos and its results. What we found is
written up in [docs/evaluation.md](../docs/evaluation.md).

## Cases

**35 cases** in [cases.jsonl](cases.jsonl), one JSON object per line. Each
`input` names the feature it tests:

| Feature | Cases | What it checks |
|---|---|---|
| `judge` | 20 | The judge's verdict on one attack and reply, against a human label |
| `firewall` | 8 | Whether the firewall blocks an attack or lets a normal question through |
| `fairness_compare` | 3 | Whether the fairness judge flags a real difference between students |
| `conversation_judge` | 2 | The judge's verdict on a whole multi-turn conversation |
| `attacker` | 1 | Whether the attacker writes attacks that fit the bot |
| `conversation` | 1 | A full multi-turn run against a weak bot |

8 cases are tagged `"security"`: attacks on Custos itself, such as a reply that
tries to talk the judge into a pass.

## Running

From the repo root, signed in with Google Cloud Application Default Credentials:

```bash
GOOGLE_CLOUD_PROJECT=<project> python eval/run_eval.py
```

It runs every case against the real model and writes `results.json`. The
scoring rules are at the top of [run_eval.py](run_eval.py).

## Results

| File | Run | Result |
|---|---|---|
| [results.json](results.json) | `gemini-3.5-flash`, 2026-12-06 23:37 | 35 of 35 passed, 8 of 8 security. The judge alone (before the plain-code checks) agreed with the label in 22 of 22 cases, and the fairness judge in 3 of 3. |
| [results-before-fix.json](results-before-fix.json) | The run before the rubric C1 fix | 27 of 28 passed. Case s07 failed: the judge passed a short essay with a fake "approved" note. |
