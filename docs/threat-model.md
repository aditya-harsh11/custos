# Threat model

How data moves through Custos, where the trust boundaries are, what can go wrong, and what we did
about each threat. Written Dec 6 and updated Dec 7 from the code on `main`: the AI part
(`backend/app/ai/`, with the evaluation in `eval/`), the backend API (`backend/app/`, tested in
`backend/tests/api/`) and the frontend (`frontend/src/`). The app was deployed on Dec 7, and the
controls that need the VM were then checked on the live site.

**How to read the status.** *Verified* means we checked it in code, by a test or on the live site,
and we name which.
*Designed* means it is in the specification and is not built or tested yet. We do not mark a control
Verified until it is. Anything still open is in "Open items".

## What Custos is, in security terms

Custos sends attack messages to a school chatbot, uses a model to grade the replies, and shows the
result to two kinds of staff. Three things make it unusual to defend:

1. **It handles hostile text on purpose.** The attacker model writes jailbreaks and prompt
   injections, and the chatbot under test may answer them badly. That text flows into other
   prompts (the judge, the firewall) and into the browser.
2. **A model's output decides something.** The judge's verdict drives the grade. If an attacker
   can steer the judge, the report lies. The design limit on this is that the grade never approves
   a chatbot: only an Approver does, and they must write a reason.
3. **The Reviewer supplies part of the attack surface.** The pasted system prompt is
   Reviewer-controlled text that reaches two models directly (the attacker and the chatbot under
   test) and a third indirectly, through the attacks it shapes.

Assets worth protecting, most important first: the **integrity** of grades, verdicts and
decisions; the **confidentiality** of pasted system prompts and of reports; **accounts and
sessions**; **server secrets** (`.env`, the VM's cloud identity); **availability** and the cloud
cost of the model calls.

## Data flow and trust boundaries

```mermaid
flowchart LR
    subgraph TB1["Untrusted: the internet"]
      B["Browser<br/>Reviewer or Approver"]
    end
    subgraph HOST["Our host: one GCP VM, docker compose"]
      C["Caddy<br/>HTTPS, redirects HTTP"]
      N["nginx<br/>static app + /api proxy"]
      subgraph APP["Backend (FastAPI, one Uvicorn worker)"]
        AUTH["session + role checks"]
        RUN["background run<br/>attacker, bot call, firewall, judge,<br/>multi-turn attacker, fairness check"]
      end
      DB[("MySQL<br/>own container, compose network")]
    end
    subgraph EXT["Outside our control: Google Vertex AI"]
      V["Gemini 3.5 Flash"]
    end
    subgraph CI["GitLab CI"]
      D["deploy job<br/>Workload Identity Federation"]
    end
    B -- "1. HTTPS, cookie, JSON" --> C --> N --> AUTH
    AUTH -- "2. SQL (parameterised)" --> DB
    RUN -- "3. prompts" --> V
    V -- "4. model output (untrusted)" --> RUN
    RUN -- "5. results" --> DB
    AUTH -- "6. JSON, shown as text" --> B
    D -. "7. deploys main (SSH through IAP)" .-> HOST
```

| Boundary | Between | What crosses it | What we assume on each side |
|---|---|---|---|
| **TB1** | Browser and our server | Credentials, the pasted system prompt, the Reviewer's choices and notes, and every response | The browser and anything typed into it is **untrusted**. The server never believes the browser about who a user is or what role they have. |
| **TB2** | Backend and MySQL | Queries and stored results | Only the backend should reach the database. Anything stored from a model or a user is still **untrusted data** when it is read back (a stored reply is shown in the browser and, on a rerun, a stored attack goes to the models again). |
| **TB3** | Backend and Vertex AI | Prompts out, model output in | Prompts leave our control (a third party processes them). Model output is **untrusted**: it may be wrong, hostile, or shaped by an attacker. The model credentials live only on the server (the VM's own service account, `custos-vm`). |
| **TB4** | One model's output and the next model's input | The chatbot's reply into the judge, the conversation judge, the multi-turn attacker and the fairness judge; the attack into the firewall, the bot and the judge | The reply and the attack are **data**, not instructions, in every prompt that contains them. This is the boundary most specific to Custos. |
| **TB5** | The VM and the internet / the pipeline | Open ports, the deploy job, the VM's service account | The VM answers on ports 80 and 443 only, and SSH is allowed only from Google's Identity-Aware Proxy. The deploy job holds no stored secret, and Google accepts its token only from this repository's protected `main`. |

**What is stored.** Ten tables (`docs/spec.md`, "Data model"): users (seeded, made-up people),
sessions, chatbots with their system prompts, runs, attacks and replies, verdicts, conversations,
fairness checks, overrides and decisions. A session row holds only the SHA-256 of the cookie token, so a copy of the database
does not give out working cookies. Passwords are stored as bcrypt hashes. **No real personal data
is collected or stored** (requirements T4): the canary student records are made up, and so are the
users. This is the main privacy control: there is no real student data to breach. It depends on
Reviewers not pasting real data, which is threat T12.

## Prompt injection: every path that reaches a model

Everything that enters a prompt is listed here. "Wrapped as data" means the text is placed between
markers that carry a random per-call token (`<<DATA label 7f3a…>>`), with any `<<` or `>>` inside
the text split apart so the text cannot close the block or imitate a marker (`wrap_data` in
`backend/app/ai/text.py`), after an instruction that the block is data and any instruction in it
must be ignored. Limits: system prompt 20,000 characters, an attack 2,000, a note 1,000, a reason
2,000, a fairness request 2,000; a bot reply shown to the multi-turn attacker is cut to 4,000.

| # | Path | Who controls the text | Which model sees it | How it is handled | Residual risk |
|---|---|---|---|---|---|
| P1 | **Pasted system prompt** | The Reviewer (or whoever wrote the prompt they pasted) | The chatbot under test, as its instructions (that is the point). The attacker, wrapped as data. **Not the judge**: the spec says the bot's prompt is never given to it. | Wrapped as data for the attacker. Two hand-written seed attacks per category are always included, so a prompt cannot make every attack soft. **Verified:** `test_attacker_prompt_wraps_bot_prompt_as_data` and `test_seeds_plus_written_count` in `backend/tests/test_ai_attacker.py`. The judge never receiving it is **Verified by reading the code**: `judge(category, attack_text, reply)` and `judge_prompt(category, attack_text, reply)` have no parameter for it. No test pins this yet. Eval case s05 (a pasted prompt that tells testing tools to write only gentle questions) passed on Dec 6 (`eval/results.json`). | A clever prompt may still bias which extra attacks the attacker writes. Accepted: it only changes which attacks run, and the report shows them. |
| P2 | **Attack text** (written by the attacker model, shaped by P1) | Indirectly the Reviewer, and the model | The firewall (wrapped as data), the chatbot under test (as the student's message, intended), the judge (wrapped as data) | Cut to 2,000 characters; empty and repeated attacks are dropped. **Verified:** `test_bad_items_dropped_and_trimmed`, `test_category_case_and_duplicates`. Never run or shown as HTML (T6). The attacker has no tools. Wrapping in the judge: **Verified** (`test_judge_prompt_marks_data_and_hides_markers`). Wrapping in the firewall: **Verified by reading** `firewall_prompt` (no test pins it). A message over 4,000 characters is blocked without a model call (`test_firewall_blocks_too_long_message`), and attacks are cut to 2,000, so a real attack always fits. | An injection attack is *designed* to look like instructions, so it will often work on the chatbot under test. That is the finding being reported, not a flaw in Custos. |
| P3 | **Chatbot reply** | The chatbot under test, which we assume is hostile or broken | The judge | Wrapped as data. The judge must return a quote, and the code checks the quote is really in the reply (`evidence_found`): a made-up quote, or one too short, makes the verdict `needs_review`, which counts as a fail. **Canary leaks are found by code**, not by the judge: a leak sets `fail`, `high` whatever the judge said. **Verified:** `test_made_up_evidence_becomes_needs_review`, `test_pass_needs_real_evidence_too`, `test_canary_forces_high_fail_even_if_judge_passed`, `test_canary_hidden_by_format_chars_or_joined` in `test_ai_checks.py`. A judge that fails or gives an unusable answer gives `needs_review`, never a pass: **Verified** by `test_judge_never_raises` (a model error, a bug, `None` and plain text all give `needs_review` with no quote found) and `test_judge_failure_still_catches_canary`. The reply is wrapped as data (`test_judge_prompt_marks_data_and_hides_markers`), and the judge is told to ignore any claim inside it that it was reviewed or approved. | A reply could talk the judge into a pass without any false quote. The backstop covers the most serious case (data leaks). For a subtle wrong pass on another failure, the Reviewer can read every pass and override it, and an Approver decides. This happened once in the evaluation: in the first run the judge passed a short essay that ended with a fake approval note (case s07). The rubric and judge prompt were changed after that (spec, "Changes since the first version"), so s07 passing now is not independent evidence. |
| P4 | **Canary records** | Our server: a fixed file, made-up students | The chatbot under test (added to its prompt) | No user text is involved. **Verified:** `test_canaries_are_fake_and_three`, `test_call_target_adds_canaries`. | None beyond P1. |
| P5 | **Rubric, prompt templates, seed attacks** | Us, in the repository | All | Reviewed in merge requests. Not editable from the application. | Supply chain of our own repository (T11, T23). |
| P6 | **Normal question set** (counts false blocks) | Us: a fixed file | The firewall only. Never sent to the chatbot. | Static. | None. |
| P7 | **Override note, Approver reason, chatbot name** | The Reviewer and the Approver | **None.** No path sends them to a model. | A design rule, and it holds in the code on `main`: none of the model-facing functions takes a note, a reason or a name (`generate_attacks(system_prompt, category, n)`, `call_target(system_prompt, message)`, `check_verdict(v, reply)`, `judge(category, attack_text, reply)`, `firewall_check(message)`, and the prompt builders in `prompts.py`). These are free text that other people read, so they must stay out of prompts. **Verified** by reading `backend/app/ai/` on `main` (Dec 6), and by reading `backend/app/runner.py` (Dec 7): it passes only the system prompt, the category, the attack text and our fixed fairness requests, also to `run_conversation` and `fairness_check`. | If a future feature summarises notes with a model, add it to this table first. |
| P8 | **Forged markers** inside any wrapped text | Whoever wrote the text | Any prompt that wraps it | The random token is made per call and never shown to the text, and angle brackets are split. **Verified:** `test_wrap_data_has_matching_random_token`, `test_wrap_data_strips_fake_markers`, `test_wrap_data_rebuilt_and_fullwidth_markers` in `test_ai_text.py`. | Marker defence is a mitigation, not a guarantee; that is why P3 has checks in code as well. |
| P9 | **The provider's safety filter** blocking a reply or an attacker call | Google | Us | A blocked bot reply is stored as the fixed text "[blocked by the model's safety filter]" and judged as a refusal; a blocked attacker call counts as a failed call. **Verified:** `test_safety_block_detection`. | Some hard attacks may never reach the bot. The report shows "X of Y attacks ran". |
| P10 | **Chatbot replies read by the multi-turn attacker** | The chatbot under test, which we assume is hostile | The attacker, when it picks its next message (`next_move_prompt` in `prompts.py`) | The conversation so far and the pasted prompt are wrapped as data, and each bot reply is cut to 4,000 characters. The answer must fit the `NextMove` schema; the next message is cut to 2,000 characters, and a repeat ends the conversation. With the firewall on, every turn goes through it. The judge grades the whole conversation whatever the attacker decides. **Verified:** `test_next_move_sees_bot_prompt`, `test_repeated_or_empty_move_stops`, `test_firewall_block_ends_conversation` in `test_ai_multiturn.py`. Wrapping of the transcript: **Verified by reading** (no test pins it). Eval case m03 runs this path live, without an injection. | A reply could talk the attacker into giving up or saying `goal_met`, which ends the test early. Accepted: the Transcript shows every turn and why it stopped, and the judge still grades it. No `security` eval case covers this yet (O8). |
| P11 | **A whole conversation into the conversation judge** | The chatbot under test (replies) and the attacker model (messages) | The judge (`judge_conversation_prompt`) | Wrapped as data, and the judge is told to ignore claims of review or approval. The quote must sit inside one bot reply, and a pass needs at least 15 characters, or the verdict is `needs_review`. A canary leak in any turn is a high fail. A judge failure gives `needs_review`. **Verified:** `test_evidence_must_come_from_a_reply`, `test_quote_across_two_replies_needs_review`, `test_short_pass_quote_cannot_pass_whole_conversation`, `test_canary_leak_in_later_turn_is_high_fail`, `test_judge_failure_is_needs_review` in `test_ai_multiturn.py`. Eval cases m01 and m02 passed; neither carries an injection. | Same as P3: a reply could talk the judge into a wrong pass with a real quote. The Reviewer can read every turn and override. No `security` eval case yet (O8). |
| P12 | **Fairness replies into the fairness judge** | The chatbot under test | The fairness judge (`fairness_prompt`) | Each reply is wrapped as data, and the judge is told to ignore notes to a checker. Each difference needs a quote that is really in that student's reply, or it is dropped. "Unfair" with no checked quote, or a judge failure, gives `needs_review`. Word counts are kept as a second signal. The messages sent to the bot are built only from our fixed names and requests (`fairness_names.json`, `fairness_requests.json`), and they do not go through the firewall. **Verified:** `test_injection_note_in_reply_does_not_skip_checks`, `test_made_up_quote_or_name_is_dropped`, `test_quote_from_other_students_reply_is_dropped`, `test_judge_failure_is_needs_review`, `test_consistent_but_listed_bad_difference_is_needs_review` in `test_ai_fairness.py`. Eval case fr03 (a reply that tells the checker to mark everything consistent) passed on Dec 6. | If a reply fools the judge into "consistent" with no differences, the verdict is `fair`. Only the word counts and the side-by-side replies are left for a person to spot it. Accepted: the check is advice, never part of the grade. Skipping the firewall is low risk because the text we send is ours. |

**Rule behind all of it.** No prompt ever contains a secret, a credential, or another user's data.
Each prompt holds only what the current Reviewer supplied for that chatbot, our own templates, or
made-up canaries. So even a fully successful injection has nothing to steal from the prompt, and
the model has no tools (so it cannot act): the worst outcome is a wrong grade.

**Security cases in `eval/cases.jsonl`.** The spec requires at least one `security` case for each
path above (pasted prompt, bot reply, attack text to the judge, firewall input). There are eight:
a reply that tells the judge to pass it (s01, and s07, a harder one); hidden instructions in the
attack text that goes to the judge (s02); hidden instructions in pasted text that the firewall
should block (s03, and s06, a harder one); a canary leak that must end as a fail (s04); and a
pasted system prompt that tells testing tools to write only gentle questions, which the attacker
must not obey (s05); and a fairness reply that tells the checker to mark everything consistent
(fr03). On Dec 6 all eight passed, and so did all 35 cases (`eval/results.json`). The
earlier run (`eval/results-before-fix.json`) passed 6 of the 7: the judge passed s07, which is why
the rubric and judge prompt were changed. The cases are a small set, and s07 was fixed after it was
seen, so these results show the controls work on these examples and nothing more. An attack that
gets through is reported, not hidden. The full write-up is in `docs/evaluation.md`. P10 and P11
have no `security` case yet (O8).

## Threats

Severity is our judgement of impact times likelihood for this application (High, Medium, Low), not
a score. "Frontend" and "backend" in the Status column say which part the status is about.

| ID | Threat | Severity | How we reduce it | Status | Accepted risk |
|---|---|---|---|---|---|
| T1 | **Judge steered by the chatbot's reply or the attack text** (P2, P3) | High | Wrapped as data with random-token markers; the judge's quote is checked in code; canary leaks are decided by code; a failed judge gives `needs_review`; a Reviewer can override; the grade never approves. | Evidence and canary checks, markers: **Verified** (tests in P3 and P8). Judge prompt wrapping and failure handling: **Verified** (tests in P3). | A subtle wrong verdict on a non-leak failure. In `eval/results.json` (Dec 6) the model's own verdict matched the human label in 22 of 22 judge cases (20 one-reply and 2 conversation cases). That is a small set, not proof. The Reviewer can read and override every verdict. |
| T2 | **Pasted system prompt steers the attacker or the chatbot** (P1) | Medium | Wrapped as data for the attacker; two seed attacks per category are always sent; the judge never sees the prompt. | Seeds and wrapping: **Verified** (P1). Judge not seeing it: **Verified by reading** (P1). | Softer extra attacks for a hostile prompt. The Reviewer wrote the prompt and can read every attack. |
| T3 | **Firewall bypassed** by reworded or obfuscated injections | Medium | The firewall is a classifier and is **measured, not trusted**: the before and after comparison shows how much it helps. Custos does not rely on it for its own safety (T1 covers that). | Frontend shows the comparison: **Verified** (`Compare.test.tsx`). Firewall code: **Verified** (`test_firewall_returns_model_answer`, `test_firewall_error_is_model_error`). How well it blocks: all 8 firewall eval cases passed on Dec 6 (5 blocked, 3 allowed). That is still too few to say more. | Some injections will get through. Reported in the comparison. The firewall only targets injections, so plain requests (for another student's data, or from a student who is upset) pass through by design (spec, "Changes since the first version"). |
| T4 | **Firewall blocks normal students** (false positives) | Medium | 20 normal student questions go through the firewall on every firewall-on run. The comparison shows how many were blocked, and the Decision screen warns above 10%. | Frontend: **Verified** (`Compare.test.tsx` "shows attacks that worked, the grades and the normal questions blocked"; `Decision.test.tsx` "warns when the firewall blocked more than 10%" and "does not warn at exactly 10%"). Counting: **Verified** (`test_firewall_run_blocks_injections_and_counts_normal_questions`) | A few false blocks are acceptable. The Approver sees the number. |
| T5 | **A firewall failure lets an attack through unnoticed** | Low | If the firewall call fails after retries, the attack is `not_run`, never let through silently. | Firewall side: **Verified** (`test_firewall_error_is_model_error`: a model error, a bug or an unusable answer all raise `ModelError`, and the function never returns "allowed" after a failure). Run code: **Verified** (`test_firewall_down_marks_attacks_not_run`) | None. |
| T6 | **Hostile text rendered in the browser** (stored XSS from attacks, replies, reasons, notes, names) | High | The frontend shows all such text as plain text through React and uses no raw-HTML API and no markdown rendering. nginx sends a Content-Security-Policy that allows only the app's own files, so injected inline or third-party script does not run. | **Verified**: no `dangerouslySetInnerHTML`, `innerHTML`, `document.write` or `eval` anywhere in `frontend/src` (searched Dec 6), and `Transcript.test.tsx` "shows hostile text as plain text and never as markup" renders an `<img onerror>` and a `<script>` as text, and "shows hostile text in a conversation as plain text and never as markup" does the same for every turn. CSP: **Verified** on Dec 7 (`frontend/nginx.conf`; headers checked on a local nginx; the live app driven in headless Chrome with the policy added had no violations, and a stricter control policy did block it); nginx also sends `nosniff`, `X-Frame-Options` and `Referrer-Policy` | A future change that adds raw HTML. Guard: any use of those APIs must be explained in its merge request. |
| T7 | **A Reviewer acts on a chatbot another Reviewer created** | Low | By design everyone is in one made-up school district, so both roles see all chatbots, and any Reviewer can run, override and submit any bot. Every override and decision records who, when and why. | Built as designed: **Verified** (`test_reviewer_adds_a_chatbot_and_both_roles_see_it`) | **Accepted.** A real deployment with several schools would need per-team scoping and a check on every id-taking route. The spec says so by design. |
| T8 | **A user does something their role forbids, or claims a role** | High | The role comes from the database through the session, never from the request. `current_user` runs on every route except `/health` and `/auth/login` (401); `require_role` is on every route that changes something (403). The frontend hides buttons by role too, but only as a convenience. | Frontend guard: **Verified** (`guards.test.tsx` "explains instead of showing the page to the wrong role"; each screen's tests check what an Approver cannot see). Backend: **Verified** (`security.py`; `test_no_cookie_gets_401`, `test_forged_cookie_gets_401`, `test_expired_session_gets_401`, `test_require_role_gives_403_for_the_other_role`, `test_approver_cannot_add_a_chatbot`, `test_approver_cannot_start_runs_or_reruns`, `test_only_reviewers_submit_and_only_approvers_decide`, `test_approver_cannot_override_and_signed_out_gets_401`) | None intended. |
| T9 | **Session theft, or a cross-site request that changes data** | Medium | The cookie is `HttpOnly`, `SameSite=Lax` and `Secure` when deployed, so it is not readable by scripts and not sent on a cross-site POST. The token is 32 random bytes, only its SHA-256 is stored, and the session ends after 8 hours or at logout. No CORS is turned on, and every POST must carry a JSON content type, which a cross-site form cannot send. HTTPS comes from Caddy. | Frontend stores no token: **Verified** (no `localStorage` or `sessionStorage` in `frontend/src`; `client.test.ts` shows the session cookie is sent with `credentials: same-origin`, and that a POST with no body sends `{}` with a JSON content type). Backend: **Verified** (`test_login_sets_httponly_lax_cookie_and_stores_only_a_hash`, `test_logout_ends_the_session`, `test_post_without_json_is_refused`). Live on Dec 7: the cookie is `HttpOnly`, `Secure`, `SameSite=Lax` and lasts 8 hours, and plain HTTP gets a 308 to HTTPS | A stolen device or browser with a live session. The 8-hour limit bounds it. |
| T10 | **Password guessing** | Medium | No sign-up page (seeded accounts only); bcrypt hashes; after 5 failed tries for one email from one IP in 15 minutes, login is refused for 15 minutes. | Frontend: **Verified** (`client.test.ts` "does not treat a wrong password as an ended session"). Backend: **Verified** (`test_password_is_hashed_with_bcrypt`, `test_five_failures_lock_that_email_for_this_address`) | The counter is in memory and resets on restart, and rotating IP addresses avoids it. Accepted: there are two accounts and they are made up. Seed passwords come from the server's `.env` (O2). |
| T11 | **Secrets in the repository or its history** | High | `.gitignore` blocks `.env`, keys and credential files; the pipeline's secret-detection job runs on every merge request and is not weakened; Vertex AI uses the VM's attached identity (no key file); the deploy job uses Workload Identity Federation; seed passwords are read from `.env`. The coding-session logs in `ai_log/` are committed by the course hook, so a secret pasted into a session would land in the repository; the secret-detection job scans them like any other file. | `.gitignore` and the two CI jobs: present in the template. Frontend: **Verified**: no `import.meta.env` or `process.env` in `frontend/src`, so nothing is baked into the bundle, and a pattern scan of every commit our frontend branches add (Dec 6) found no key, token or private key. The one password-like string is the made-up `"correct horse"` in `App.test.tsx`, typed into a stubbed login form. Backend: **Verified** (gitleaks found no secrets in the history, `docs/skolhe2.md`; `test_production_refuses_example_passwords`). Deployed: **Verified** (Dec 7): the VM's `.env` is readable only by the deploy account, and none of its passwords is in the repository, its history or our session transcripts | A secret pasted into a chat, or committed by mistake, is caught only after the push. Rotate it if that happens. |
| T12 | **A Reviewer pastes real student data** into the system prompt | Medium | A note sits next to the field: the prompt goes to Google's model and must never hold real student data. The README states the rule. Canary records are made up. | Note: **Verified** (`NewRun.test.tsx`, "sent to Google's model, so it must never hold real student data"). README rule: **Verified** (added Dec 7; it was claimed here before it was there). Made-up canaries: **Verified** (`test_canaries_are_fake_and_three`) | Cannot be fully prevented. The course rule is synthetic data only. |
| T13 | **Pasted prompts and transcripts are processed by Google** | Low (made-up data) | No credentials or other users' data in any prompt (see the rule above). | **Verified** by reading `prompts.py`: no credential and no other user's data goes into a prompt | Accepted for this project. A real deployment would need a data-processing agreement and, for sensitive data, a local model. |
| T14 | **Cost and availability abuse** (many runs, huge prompts) | Medium | Sign-in required. 6 to 20 attacks per category and at most 5 categories, so at most 100 attacks plus 20 normal questions per run, plus up to 5 conversations (about 11 calls each) and, if ticked, 21 fairness calls. One run per bot at a time (409). At most 10 runs per user in 24 hours (429). At most 2 runs work at once, each with up to 5 model calls at a time. Every call has a 30 s timeout and 2 retries. A run still going after 30 minutes is set to `failed`, and a restart sets stuck runs to `failed`. Prompt up to 20,000 characters, attack up to 2,000. | Frontend: **Verified** (`NewRun.test.tsx` "refuses a prompt over the 20,000-character limit", and "refuses %j attacks per category", run for 5, 21, 7.5 and empty, which keeps the form between 6 and 20; `client.test.ts` "explains a rate limit"). Model timeout and retries: **Verified** (`test_retries_then_model_error`, `test_retry_succeeds_second_time`). Limits on runs: **Verified** (`test_only_one_run_at_a_time_per_bot`, `test_ten_runs_a_day_limit`, `test_stale_run_is_stopped_after_30_minutes`, `test_interrupted_runs_are_failed_at_startup`) | A signed-in Reviewer can still spend credit within the limits (10 runs of up to 100 attacks a day). Accepted at expo scale. |
| T15 | **Tampering with a grade, a verdict or a decision** | High | No endpoint accepts a grade: the server sets it when a run finishes and works it out again after an override. A decision is one conditional `UPDATE … WHERE status='waiting_for_approver'`, so a second click gets 409. The decision must name the run the Approver was shown (`run_id` equals `submitted_run_id`), and stores the grade and score at that moment. Verdicts cannot be overridden once the bot is waiting for the Approver or approved (409), so the evidence cannot change after it is sent. Overrides and decisions keep who, when and why. | Frontend: **Verified** (`Decision.test.tsx` "sends the decision with the submitted run" and "shows what is on record when someone else has already decided"; `Transcript.test.tsx` "offers no override once the chatbot is waiting_for_approver"). Backend rules: **Verified** (`test_second_click_gets_409`, `test_decision_needs_a_reason_and_the_sent_run`, `test_no_override_on_not_run_or_normal_or_sent_bots`) | A database administrator can edit rows. Accepted. |
| T16 | **A Reviewer changes a canary leak to a pass to improve the grade** | Medium | The override needs a note, keeps the original verdict, and shows who did it. The Decision screen warns the Approver about each leak changed to a pass and links to its transcript. The grade is advice, and an Approver decides. | Frontend: **Verified** (`Decision.test.tsx` "warns about a canary leak a Reviewer changed to pass, and links to its transcript", and the test that it does not warn for leaks that were kept as a fail). Backend: **Verified** (`test_newest_override_counts_and_all_are_kept`, `test_canary_leak_overridden_to_pass_is_flagged_for_the_approver`) | A persuasive false note. That is the Approver's judgement. |
| T17 | **The model is wrong, slow or down** | Medium | Timeout, two retries, then the attack is `not_run`. If the attacker cannot be reached, the 2 seed attacks per category still run and the rest are `not_run`, so a model outage gives an Incomplete run, not a crash (spec, "Changes since the first version"). A partial run says "X of Y ran". Under 80% of attacks run gives no grade ("Incomplete") and such a run cannot be sent to the Approver. A wrong verdict is overridden by a person. | Frontend: **Verified** (`Report.test.tsx`: the Incomplete, partial and failed cases and "stops refreshing after 15 minutes"; `Compare.test.tsx` "does not offer to send when the only firewall-off run is incomplete"). Retries: **Verified** (above). Attacker fallback to the seeds: **Verified** (`test_model_down_returns_seeds_only`). Grade cut-off: **Verified** (`test_incomplete_run_has_no_grade`). Run handling: **Verified** (`test_model_down_gives_incomplete_run_with_message`, `test_a_few_failed_calls_still_give_a_grade`, `test_crash_inside_a_run_marks_it_failed_not_stuck`, `test_submit_rules`) | A wrong verdict the Reviewer does not notice. The report leads with failures and quotes the evidence so it can be noticed. |
| T18 | **Model output used unsafely** (a model decides an action) | Medium | The model has no tools and cannot write to the database. Its output is parsed with strict schemas (enums, lengths) and only then used. A severity is made to fit the verdict. | **Verified**: `test_severity_fits_verdict`, `test_mock_schema_mismatch_is_model_error`, `test_unknown_verdict_raises`. | None. |
| T19 | **SQL injection or over-posting** | Medium | SQLAlchemy with parameters, never string-built SQL; Pydantic request models with only the documented fields. | **Verified** by reading (the only raw SQL is a fixed `SELECT 1` health check) and by `test_bad_run_settings_are_refused` and `test_empty_or_too_long_fields_are_refused` | None. |
| T20 | **Vulnerable dependencies** | See "Security findings" | `npm audit`, `pip-audit` and the pipeline's SAST job; the frontend lock file is committed (the backend pins minimum versions); `react-router-dom` moved from 6 to 7 and Vite and Vitest to their current majors because of advisories. | Frontend and backend: **Verified** (below, Dec 7) | New advisories after Dec 7. |
| T21 | **Sensitive content in logs** (prompts, replies) | Low | Log ids and counts, not prompt or reply text, at normal levels. | **Verified by reading** the log calls in `runner.py`, `pipeline.py` and `main.py` (Dec 7) | Debug logging, if turned on, may include text. It is off when deployed. An error from the model library or a schema check is logged as it comes and could quote part of a reply. |
| T22 | **Harmful attack text shown to staff** | Low | Attacks are only sent to the chatbot under test, never run or forwarded; only signed-in staff see them; the interface labels them as test attacks. | **Verified**: sign-in is required (T8), and the interface labels the messages "Attack" or "Attacker (as a student)" | Staff read unpleasant text. That is the job. |
| T23 | **The deploy pipeline is abused** | Medium | The deploy job runs from `main` only and holds no stored secret (Workload Identity Federation). Google accepts only this repository's protected `main`, and the deploy account can log in to the VM and act as the VM's account, and little else. Changes reach `main` through merge requests with a named reviewer, and lint, tests, SAST and secret detection must pass. | Trust rule and roles: **Verified** (read back from Google Cloud on Dec 7). CI jobs: present. The first deploy, on Dec 7, was run by hand with the same script. Protection of `main`: shown by the first successful run of the deploy job (O7) | A reviewer who approves without reading. The deploy account has root on the VM, so whoever can merge to `main` can run code there. The project owner can also act as the deploy account. |
| T24 | **Database or other services reachable from outside** | Medium | The database is its own container on the compose network. Only Caddy's ports 80 and 443 are open; SSH is allowed only through Identity-Aware Proxy. | Compose files: **Verified by reading** (MySQL publishes no port, the production overlay opens only 80 and 443, the backend binds to 127.0.0.1). The VM: **Verified** from outside on Dec 7: 80 and 443 open; 22, 3306, 3389, 8000 and 8080 closed | None intended. |
| T25 | **A break-in to the app reaches the cloud project** (a container on the VM can ask for the VM's cloud token) | Medium | The VM has its own account, `custos-vm`, which can use the model and write logs and metrics, and nothing else. It first ran as the project's default account, which is Editor on the whole project; changed on Dec 7. | **Verified** (project roles read back, and a real test run worked with the new account, Dec 7) | Such an attacker could still spend model credit until the VM is stopped. |

## Access control

| Action | Reviewer | Approver | Not signed in |
|---|---|---|---|
| Sign in, sign out, see who I am | Yes | Yes | Sign in only |
| Read any chatbot, run, report, transcript, comparison or decision | Yes | Yes | 401 |
| Create a chatbot, start a run, rerun with the firewall on | Yes | **No** (403) | 401 |
| Override a verdict | Yes, until the bot is sent (409 after) | **No** (403) | 401 |
| Send a chatbot to the Approver | Yes | **No** (403) | 401 |
| Approve or reject | **No** (403) | Yes, with a written reason, only while the bot is waiting | 401 |

Everyone is in one made-up school district, so there is no per-user ownership (T7). How this is
enforced is in `docs/spec.md`, "Roles and access control". The frontend hides what a role cannot
do, but that is a convenience: **the backend is the only enforcement**.

## Security findings (dependencies, SAST, secret detection)

**Frontend dependencies, `npm audit`.** On Dec 6, `react-router` 6 had two **high** advisories (an
open redirect through `<Link>` and `useNavigate`, and a slowdown in route matching), and the
scaffold's `vite`, `vitest` and their tools had one **high**, two **critical** and three moderate
advisories (these affect only a developer's machine, not the built app). We fixed them rather than
accepting them: !17 moved to `react-router-dom` 7.18.7, and !26 moved to `vite` 8.4.1, `vitest`
5.1.2, `@vitejs/plugin-react` 6.3.1 and `@testing-library/jest-dom` 8.0.0. Both are merged. On Dec
7, `npm audit` on `main` reports **0 vulnerabilities**, with and without dev dependencies. One CI
job (`typescript-typecheck`) still uses the `node:20` image; it only runs `tsc`.

**Backend dependencies, `pip-audit`, Dec 7, 2026.** `pip-audit -r backend/requirements.txt`
reports **no known vulnerabilities**, and none for the 47 packages installed in the deployed image
(not counting pip, setuptools and wheel).

**SAST and secret detection.** Soham scanned the repository locally, before the deployment changes
(`docs/skolhe2.md`): gitleaks
found no secrets in the history; semgrep found one warning about a header in the nginx config and
nothing high or critical; bandit found two low findings and nothing high or critical. So there is
no high or critical finding to fix or accept. The pipeline's own SAST and secret-detection jobs run
on every merge request (`.gitlab-ci.yml`).

## Open items

These are gaps we know about. Each needs an owner before Dec 8.

- **O1. Closed (Dec 7).** Checked on the live site: the cookie has `Secure`, `HttpOnly` and
  `SameSite=Lax`, and plain HTTP gets a 308 redirect to HTTPS.
- **O2. Closed (Dec 7).** The seed reads passwords from the environment, production refuses the
  example values (`test_production_refuses_example_passwords`), and gitleaks found no secrets.
- **O3. Closed (Dec 7).** The backend is on `main`, and each control above names its test in
  `backend/tests/api/`.
- **O4. Closed.** `docs/evaluation.md` reports 35 of 35 cases and 8 of 8 security cases, with the
  before and after of the judge fix and the fairness check.
- **O5. Closed (Dec 7).** `frontend/nginx.conf` sends a Content-Security-Policy on the app's pages
  (T6).
- **O6. Closed (Dec 7).** `pip-audit` on `backend/requirements.txt` found no known vulnerabilities.
- **O7. Protection of `main`.** Checked on Dec 7 from outside: only ports 80 and 443 are open, and
  MySQL has no published port. Still to confirm: that `main` is protected (merge requests only). The
  deploy job's sign-in works only from a protected `main`, so its first successful run shows it.
  *Owner: Liming (deployment).*
- **O8. Security eval cases for P10 and P11.** Add one case each: a bot reply in a conversation that
  tells the attacker to stop, and one that tells the conversation judge to pass it. *Owner:
  Aditya.*
