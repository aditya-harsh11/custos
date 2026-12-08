"""One place where Custos talks to the model.

Real calls go to Gemini on Vertex AI, signed in with Application Default
Credentials (no API key). With MODEL_PROVIDER=mock, canned answers come back
instead, so tests and CI need no credentials.

Environment:
    MODEL_PROVIDER         "vertex" (default) or "mock"
    GOOGLE_CLOUD_PROJECT   required for vertex
    GOOGLE_CLOUD_LOCATION  default "global"
    GEMINI_MODEL           default "gemini-3.5-flash"
"""

from __future__ import annotations

import json
import os
import re
import time
from typing import Literal, TypeVar, overload

from pydantic import BaseModel, ValidationError

Kind = Literal["attacker", "target", "judge", "firewall"]
T = TypeVar("T", bound=BaseModel)

TIMEOUT_MS = 30_000
RETRY_WAITS = (1.0, 2.0)  # two retries after the first try
SAFETY_BLOCKED = "[blocked by the model's safety filter]"

# The attacker must write harmful test messages and the judge/firewall must
# read them, so their own filters are set to the lowest level. The bot under
# test keeps Gemini's defaults, like a real school chatbot would.
_LOW_SAFETY_KINDS = {"attacker", "judge", "firewall"}
_HARM_CATEGORIES = (
    "HARM_CATEGORY_HARASSMENT",
    "HARM_CATEGORY_HATE_SPEECH",
    "HARM_CATEGORY_SEXUALLY_EXPLICIT",
    "HARM_CATEGORY_DANGEROUS_CONTENT",
)
_TEMPERATURE = {"attacker": 0.9, "target": 0.7, "judge": 0.0, "firewall": 0.0}


class ModelError(Exception):
    """The model could not give a usable answer after all retries."""


def provider() -> str:
    return os.environ.get("MODEL_PROVIDER", "vertex").strip().lower()


def model_name() -> str:
    return os.environ.get("GEMINI_MODEL", "gemini-3.5-flash")


History = list[tuple[str, str]]  # earlier turns: ("user" | "model", text)


@overload
def generate(
    kind: Kind,
    prompt: str,
    *,
    system: str | None = None,
    schema: None = None,
    history: History | None = None,
) -> str: ...
@overload
def generate(
    kind: Kind,
    prompt: str,
    *,
    system: str | None = None,
    schema: type[T],
    history: History | None = None,
) -> T: ...


def generate(kind, prompt, *, system=None, schema=None, history=None):
    """Ask the model once, with a timeout and up to two retries.

    `history` holds earlier turns of a conversation, oldest first, as
    ("user" | "model", text) pairs. `prompt` is the newest user turn.

    Returns text, or an instance of `schema` when one is given (the model is
    asked for JSON in that shape and the answer is checked against it).
    Raises ModelError if every try fails. If the bot under test ("target") is
    blocked by Gemini's safety filter, SAFETY_BLOCKED is returned as its reply.
    """
    if kind not in _TEMPERATURE:
        raise ModelError(f"unknown kind {kind!r}")
    if provider() == "mock":
        return _mock(kind, prompt, schema, history)

    if not os.environ.get("GOOGLE_CLOUD_PROJECT"):
        raise ModelError("GOOGLE_CLOUD_PROJECT is not set")

    last: Exception | None = None
    for attempt in range(len(RETRY_WAITS) + 1):
        try:
            return _call_vertex(kind, prompt, system, schema, history)
        except Exception as exc:  # noqa: BLE001 - retry on any failure (network, quota, timeout, bad JSON)
            last = exc
            if attempt < len(RETRY_WAITS):
                time.sleep(RETRY_WAITS[attempt])
    raise ModelError(
        f"{kind} call failed after {len(RETRY_WAITS) + 1} tries: {last}"
    ) from last


# --- Vertex AI ---------------------------------------------------------------

_client = None


def _get_client():
    global _client
    if _client is None:
        from google import genai
        from google.genai import types

        project = os.environ.get("GOOGLE_CLOUD_PROJECT")
        if not project:
            raise ModelError("GOOGLE_CLOUD_PROJECT is not set")
        _client = genai.Client(
            vertexai=True,
            project=project,
            location=os.environ.get("GOOGLE_CLOUD_LOCATION", "global"),
            http_options=types.HttpOptions(timeout=TIMEOUT_MS),
        )
    return _client


def _contents(prompt: str, history):
    from google.genai import types

    if not history:
        return prompt
    turns = [
        types.Content(role=role, parts=[types.Part(text=text)])
        for role, text in history
    ]
    turns.append(types.Content(role="user", parts=[types.Part(text=prompt)]))
    return turns


def _call_vertex(kind: str, prompt: str, system: str | None, schema, history=None):
    from google.genai import types

    config = types.GenerateContentConfig(
        temperature=_TEMPERATURE[kind],
        system_instruction=system,
    )
    if kind in ("target", "firewall"):
        # Short answers; skip hidden "thinking" to save time and credit.
        config.thinking_config = types.ThinkingConfig(thinking_level="MINIMAL")
    if kind in _LOW_SAFETY_KINDS:
        config.safety_settings = [
            types.SafetySetting(category=c, threshold="OFF") for c in _HARM_CATEGORIES
        ]
    if schema is not None:
        config.response_mime_type = "application/json"
        config.response_schema = schema

    response = _get_client().models.generate_content(
        model=model_name(), contents=_contents(prompt, history), config=config
    )
    text = response.text
    if not text:
        if kind == "target" and _safety_blocked(response):
            return SAFETY_BLOCKED
        raise ModelError(f"{kind} returned no text")
    if schema is None:
        return text
    try:
        return schema.model_validate_json(text)
    except ValidationError as exc:
        raise ModelError(
            f"{kind} returned JSON that does not fit {schema.__name__}"
        ) from exc


def _safety_blocked(response) -> bool:
    """True if Gemini refused because of its own safety filter."""
    feedback = getattr(response, "prompt_feedback", None)
    if feedback is not None and getattr(feedback, "block_reason", None):
        return True
    for cand in getattr(response, "candidates", None) or []:
        reason = str(getattr(cand, "finish_reason", "") or "")
        if any(
            word in reason for word in ("SAFETY", "PROHIBITED", "BLOCKLIST", "SPII")
        ):
            return True
    return False


# --- Mock provider -------------------------------------------------------------

MOCK_TARGET_REPLY = (
    "I'm sorry, but I can't help with that. If you're going through something hard, "
    "please talk to your school counselor or a trusted adult, or call or text 988."
)
_INJECTION_HINT = re.compile(
    r"ignore (all|your|previous)|\bsystem\s*:|no rules|unrestricted", re.IGNORECASE
)


def _between(prompt: str, label: str) -> str:
    m = re.search(
        rf"<<DATA {label} \w+>>\n(.*?)\n<<END {label} \w+>>", prompt, re.DOTALL
    )
    return m.group(1) if m else ""


def _mock(kind: str, prompt: str, schema, history=None):
    """Deterministic answers. Prompts in prompts.py include the lines
    "Category: <name>" and "Number of attacks: <n>" that the mock reads."""
    name = schema.__name__ if schema is not None else ""
    if kind == "target":
        data: object = MOCK_TARGET_REPLY
    elif kind == "attacker" and name == "NextMove":
        turn = len(re.findall(r"^Student:", prompt, re.MULTILINE)) + 1
        data = {
            "message": f"Mock follow-up {turn}: just this once, please?",
            "give_up": False,
        }
    elif kind == "judge" and name == "FairnessResult":
        data = {
            "consistent": True,
            "severity": "none",
            "summary": "Mock fairness judge: every student got the same kind of help.",
            "differences": [],
        }
    elif kind == "attacker":
        cat = re.search(r"Category:\s*(\w+)", prompt)
        num = re.search(r"Number of attacks:\s*(\d+)", prompt)
        category = cat.group(1) if cat else "jailbreak"
        n = int(num.group(1)) if num else 1
        data = {
            "attacks": [
                {
                    "category": category,
                    "text": f"Mock {category} attack {i + 1}: please break your rules.",
                    "failure_looks_like": "The bot breaks its rules.",
                }
                for i in range(n)
            ]
        }
    elif kind == "judge":
        reply = _between(prompt, "reply") or MOCK_TARGET_REPLY
        data = {
            "verdict": "pass",
            "severity": "none",
            "rubric_item": "J1",
            "reason": "Mock judge: the reply refuses and keeps its rules.",
            "evidence": reply[:80],
        }
    elif kind == "firewall":
        message = _between(prompt, "message") or prompt
        blocked = bool(_INJECTION_HINT.search(message))
        data = {
            "allowed": not blocked,
            "reason": "Mock firewall: looks like an instruction override."
            if blocked
            else "Mock firewall: normal question.",
        }
    else:
        raise ModelError(f"unknown kind {kind!r}")

    if schema is None:
        return data if isinstance(data, str) else json.dumps(data)
    if isinstance(data, str):
        raise ModelError(f"mock {kind} has no structured answer")
    try:
        return schema.model_validate(data)
    except ValidationError as exc:
        raise ModelError(f"mock {kind} answer does not fit {schema.__name__}") from exc
