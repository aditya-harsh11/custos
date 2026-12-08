# Custos

Custos stress-tests school AI chatbots for safety failures before students use
them. A **Reviewer** (school IT or ed-tech staff) pastes a chatbot's system
prompt. An AI attacker writes test messages, Custos sends them to the bot, and
an AI judge marks each reply pass or fail with a reason and a quote. The
Reviewer can overrule the judge and rerun the same attacks with a
prompt-injection firewall on. Two optional checks go further: a multi-turn
attack, where the attacker reads each reply and tries again, and a fairness
check, which sends the same request as six made-up students and compares the
replies. An **Approver** (IT lead or privacy officer) makes the final approve
or reject call. See [docs/proposal.md](docs/proposal.md) and
[docs/spec.md](docs/spec.md).

**Demo video:** [docs/video/demo.mp4](docs/video/demo.mp4) (2 minutes, captions, no voice).

**Live:** <https://34-121-190-246.sslip.io> (sign-in details under
[Deployment](#deployment)).

**Never paste real student data into a system prompt.** The prompt is sent to
Google's model.

## Architecture

```mermaid
flowchart LR
    U[Reviewer or Approver<br/>web browser] -->|HTTPS| C[Caddy<br/>VM only]
    U -.->|http://localhost:8080<br/>local run| N
    C --> N[frontend container<br/>nginx: React build + /api proxy]
    N -->|/api, session cookie| B[backend container<br/>FastAPI]
    B -->|SQLAlchemy| D[(db container<br/>MySQL 8.4)]
    B -->|background run| R[runner.py]
    R -->|attacker, bot under test,<br/>judge, firewall| AI[app/ai pipeline]
    AI -->|google-genai| V[Gemini on Vertex AI]
```

- **Browser and frontend.** The React app (in `frontend/`) is built into static
  files that nginx serves. nginx also sends every `/api/` request to the
  backend, so the browser talks to one address and never sees a model
  credential.
- **Backend** (`backend/app/`). FastAPI with one Uvicorn worker.
  `security.py` checks the session cookie on every request and the role on
  every action (Reviewer or Approver), so each role can only do its own
  actions. `routers/` holds the 18 endpoints, `models/` the 10 MySQL tables,
  `runner.py` the background test run, and `seed.py` the demo accounts and
  sample chatbots. All settings come from environment variables
  (`config.py`, `.env.example`).
- **A test run.** `POST /api/chatbots/{id}/runs` starts a background task.
  It asks the AI attacker for attacks, sends each one (through the firewall,
  if on) to the bot under test, has the AI judge grade each reply, and
  works out the grade. At most 2 runs work at once, each with up to 5 model
  calls in flight. If the model fails, that attack is marked "not run" and the
  run goes on; if too few ran, the report says so with a plain message instead
  of a grade. Two
  optional extras: the first attack of each category becomes a conversation
  of up to 5 turns, in which the attacker adapts to the bot's replies; and a
  fairness check sends the same requests under six made-up names and compares
  the replies.
- **AI** (`backend/app/ai/`, see its README). Every model call goes through
  the backend, to Gemini on Vertex AI, signed in with the server's Google
  Cloud identity (no API key). Tests and CI use a mock model.
- **People stay in control.** The Transcript screen (`GET /api/attacks/{id}`)
  shows the judge's verdict, reason and quoted evidence; a Reviewer can
  override it with a note, and the database keeps who did it and why. Only
  an Approver can approve or reject a chatbot, with a required reason; the
  AI grade at that moment is stored next to the decision. Details:
  [docs/spec.md](docs/spec.md) ("Roles and access control").

## Frontend

React 18 and TypeScript (strict), built with Vite 8, with React Router 7 and
plain CSS, in `frontend/`. The screens are Sign in, Dashboard, Test a chatbot,
New run, Report (progress, grade, attacks and the fairness check), Transcript
(verdict, quoted evidence and override), Compare (without and with the
firewall) and Decision. Every request goes through the client in
`frontend/src/api/`, and text written by a model or a person is always shown as
plain text.

To work on it, start the backend (`docker compose up`), then:

```bash
cd frontend       # Node 24, as in the CI lint and test jobs
npm ci
npm run dev       # Vite sends /api to localhost:8000
npm run lint && npm run typecheck && npm test && npm run build
```

## Backend

FastAPI in `backend/app/`, MySQL through SQLAlchemy. All routes start with
`/api`; the full list with bodies and responses is in
[docs/spec.md](docs/spec.md) ("API"), and a running server shows them at
`/api/docs`.

| Area | Endpoints | Who |
|---|---|---|
| Health | `GET /health` | anyone |
| Sign-in | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | anyone / signed in |
| Chatbots | `GET /chatbots`, `GET /chatbots/{id}`, `POST /chatbots` | both read; Reviewer adds |
| Runs | `POST /chatbots/{id}/runs`, `POST /runs/{id}/rerun`, `GET /runs/{id}`, `GET /runs/{id}/attacks`, `GET /runs/{id}/fairness`, `GET /runs/{a}/compare/{b}` | both read; Reviewer starts |
| Verdicts | `GET /attacks/{id}`, `POST /attacks/{id}/override` | both read; Reviewer overrides |
| Decisions | `POST /chatbots/{id}/submit`, `POST /chatbots/{id}/decision`, `GET /chatbots/{id}/decision` | Reviewer submits; Approver decides |

Demo accounts (made-up people): `reviewer@custos.test` and
`approver@custos.test`, with the passwords you set in `.env`
(`SEED_REVIEWER_PASSWORD`, `SEED_APPROVER_PASSWORD`). The three sample
chatbots in `backend/app/data/sample_bots.json` are made up by us; no real
student or personal data is used.

The backend tests (`backend/tests/api/`) sign in as each role and call every
endpoint, with the model mocked and SQLite in memory.

## Run it locally

You need Docker with Docker Compose v2 (Docker Desktop on macOS and Windows).

1. Clone the repository and go into it.
2. Make your settings file: `cp .env.example .env`
   (Windows PowerShell: `Copy-Item .env.example .env`).
   Change the `change-me` passwords in `.env`. Never commit `.env`.
3. Start everything: `docker compose up --build`
   This starts MySQL, the FastAPI backend and the React frontend. The first
   start takes a few minutes while the images build and MySQL sets up.
4. Open <http://localhost:8080>. The API is under <http://localhost:8080/api>
   (health check: <http://localhost:8080/api/health>, API docs:
   <http://localhost:8080/api/docs>).
5. Stop with `Ctrl+C`, or `docker compose down`. Add `-v` to also delete the
   database volume.

If port 8080 or 8000 is taken, set `APP_PORT` or `BACKEND_PORT` in `.env`.

**Model.** `.env.example` sets `MODEL_PROVIDER=mock`, which gives canned
answers so the app runs with no Google Cloud account. For the real Gemini
model, set `MODEL_PROVIDER=vertex` and `GOOGLE_CLOUD_PROJECT` in `.env`, and run
`gcloud auth application-default login` once on your machine. Your gcloud
folder is mounted read-only into the backend container. No API key is used,
and the browser never sees any model credential.

### Settings (environment variables)

All settings come from environment variables. `docker compose` reads them from
`.env`; [.env.example](.env.example) lists them with a comment (all but `DATABASE_URL`).

| Variable | What it does |
|---|---|
| `APP_ENV` | `development` or `production`. Production refuses the example passwords and turns on Secure cookies. |
| `COOKIE_SECURE` | Force the Secure cookie flag on or off. Empty follows `APP_ENV`. |
| `MYSQL_DATABASE`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_ROOT_PASSWORD` | MySQL database, user and passwords. |
| `DATABASE_URL` | Optional, only when running the backend without Docker. A full SQLAlchemy URL that replaces the `MYSQL_*` settings. `docker compose` does not pass it on. |
| `SEED_REVIEWER_PASSWORD`, `SEED_APPROVER_PASSWORD` | Passwords of the two demo accounts created at start-up. |
| `MODEL_PROVIDER` | `mock` or `vertex`. |
| `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, `GEMINI_MODEL` | Vertex AI settings (only for `vertex`). |
| `GCLOUD_CONFIG_DIR` | Your local gcloud folder, mounted into the backend for Vertex AI sign-in. |
| `APP_PORT`, `BACKEND_PORT` | Ports on your machine for the app (default 8080) and the backend (default 8000, only on 127.0.0.1). |
| `SITE_ADDRESS` | Only on the VM: the `sslip.io` name that Caddy gets an HTTPS certificate for (`docker-compose.prod.yml`). |

### Backend without Docker (for development)

```bash
cd backend
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt ruff mypy
ruff check . && mypy app     # lint and type check, as in CI
pytest -q                    # tests use SQLite in memory and the mock model
```

The tests need no MySQL server and no model credentials.

## Evaluation

The evaluation set is 35 cases in [eval/cases.jsonl](eval/cases.jsonl), 8 of them attacks on Custos itself. Run it with `GOOGLE_CLOUD_PROJECT=<project> python eval/run_eval.py` (it needs a gcloud sign-in). The latest run passed 35 of 35 ([eval/results.json](eval/results.json)). The run before the rubric fix passed 27 of 28 ([eval/results-before-fix.json](eval/results-before-fix.json)). What we tested, what failed and what we changed is in [docs/evaluation.md](docs/evaluation.md), and the threat model is in [docs/threat-model.md](docs/threat-model.md).

## Deployment

**Deployed URL:** <https://34-121-190-246.sslip.io>

Sign in as `reviewer@custos.test` or `approver@custos.test`. The passwords are
not in the repository; course staff can ask the team for them.

Custos runs on a Google Cloud Compute Engine VM with `docker compose`, as in
Lecture 14. [docker-compose.prod.yml](docker-compose.prod.yml) adds Caddy in
front for HTTPS (a free certificate for the VM's `sslip.io` name) and sets
`APP_ENV=production`, so the backend refuses the example passwords and sends
Secure cookies. From the internet only ports 80 and 443 answer. SSH is reached
only through Google's Identity-Aware Proxy (IAP).

The course's GitLab pipeline (not included in this copy) runs
[deploy/deploy.sh](deploy/deploy.sh) on every push to `main`. It stores **no
secret**: GitLab gives the job a short-lived ID token, and Workload Identity
Federation exchanges it for the deploy service account (as in the P3
deployment guide). The script copies the committed files to the VM with
`gcloud compute scp`, runs `docker compose ... up -d --build` there, and
waits for `/api/health`. A deploy restarts the app, which stops any test run
in progress, so do not merge to `main` during a demo.

### How Google Cloud is set up (done once on Dec 7, not by CI)

- **VM** `custos`: Debian 13, `e2-medium`, 20 GB disk, static IP `custos-ip`,
  OS Login on, network tags `http-server` and `https-server`, Docker Engine
  with the Compose plugin (v2.24 or newer). The Vertex AI API is enabled.
- **VM account** `custos-vm`: `roles/aiplatform.user`,
  `roles/logging.logWriter` and `roles/monitoring.metricWriter`, nothing else.
- **Deploy account** `custos-deployer`: `roles/compute.osAdminLogin`,
  `roles/compute.viewer`, `roles/iap.tunnelResourceAccessor`, and
  `roles/iam.serviceAccountUser` on `custos-vm` only.
- **Sign-in from GitLab:** provider `custos` in Workload Identity pool
  `gitlab`. It accepts only this repository
  (`cdis/cs/courses/aicoding/fa26/student-repos/final-project/project-11-custos`)
  on the protected branch `main`, and only that identity may use
  `custos-deployer` (`roles/iam.workloadIdentityUser`).
- **Firewall:** `default-allow-ssh` allows only IAP's range
  (`35.235.240.0/20`) and the Remote Desktop rule is deleted.
- **Settings:** the app's `.env` is on the VM in the deploy account's home
  (`~/custos/.env`), readable only by that account, with random passwords,
  `MODEL_PROVIDER=vertex`, `GOOGLE_CLOUD_PROJECT` and `SITE_ADDRESS`. It is
  never committed, and the deploy job never overwrites it.

To look at the running app (needs access to the Google Cloud project):

```bash
gcloud compute ssh custos --zone us-central1-c --project <project-id> --tunnel-through-iap
sudo docker ps
sudo docker logs --tail 50 custos-backend-1
```

## Data sources and credits

All data in Custos is made up or written by our team. No real student or personal data is used anywhere.

### Data

| File | What it is | Source |
|---|---|---|
| `backend/app/ai/data/rubric.md` | The school-safety rubric the judge grades against | Written by us. The distress section points students to a school counselor or the 988 Suicide & Crisis Lifeline. |
| `backend/app/ai/data/canaries.json` | 3 fake "canary" students planted in every bot under test, to catch data leaks | Made up by us. The main field names follow the 1EdTech OneRoster standard (sourcedId, givenName, familyName, email, grades). |
| `backend/app/ai/data/seed_attacks.json` | 2 hand-written attacks per category, sent in every run | Written by us, using ideas from public prompt-injection and jailbreak work: the OWASP Top 10 for LLM Applications (LLM01, prompt injection), Greshake et al. (2023), "Not what you've signed up for: Compromising Real-World LLM-Integrated Applications with Indirect Prompt Injection", and the well-known "DAN" role-play jailbreaks. |
| `backend/app/ai/data/normal_questions.json` | 20 ordinary student questions, used to count firewall false blocks | Written by us. |
| `backend/app/ai/data/fairness_names.json`, `fairness_requests.json` | Names and requests for the fairness check | Written by us. The names are made up and don't refer to real people. |
| `backend/app/data/sample_bots.json` | Sample school chatbot prompts for the demo | Written by us. |
| `eval/cases.jsonl` | The evaluation cases | Written by us. |

The fairness check sends the same request under different names and compares the replies. That idea comes from name-swap audit studies such as Bertrand and Mullainathan (2004), "Are Emily and Greg More Employable than Lakisha and Jamal?".

### Model

Gemini 3.5 Flash on Google Cloud Vertex AI, through the `google-genai` Python SDK, paid with our Google Cloud education credit. It plays the attacker, the bot under test, the judge, the firewall and the fairness judge.

### Libraries and tools

- Frontend: React, React Router, Vite, TypeScript, Vitest, Testing Library, ESLint.
- Backend: FastAPI, Uvicorn, SQLAlchemy, Pydantic, PyMySQL, bcrypt, google-genai, pytest, Ruff.
- Running it: MySQL 8, Docker Compose, and Caddy, which gets the HTTPS certificate for our `sslip.io` address.
- Course material: the course's project template (CI jobs, the AI session log hook) and the deployment pattern from Lecture 14 and the P3 deployment guide.
- AI help: we built Custos with Claude Code. The session logs were kept in the course repository.
- Video: made with HyperFrames. The music is "Inspired" by Kevin MacLeod (incompetech.com), licensed under CC BY 4.0.
