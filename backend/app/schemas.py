"""Request and response shapes of the HTTP API (the AI shapes are in app/ai/schemas.py)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer, field_validator


def _utc_iso(value: datetime) -> str:
    """The database keeps naive UTC times; send them with a Z so browsers
    show the right local time."""
    return value.replace(tzinfo=UTC).isoformat().replace("+00:00", "Z")


UtcDatetime = Annotated[datetime, PlainSerializer(_utc_iso, return_type=str)]


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    email: str
    role: str


class LoginIn(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1, max_length=128)


class OkOut(BaseModel):
    ok: bool = True


class PersonOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str


class ChatbotIn(BaseModel):
    name: str = Field(max_length=100)
    system_prompt: str = Field(max_length=20_000)

    @field_validator("name", "system_prompt")
    @classmethod
    def not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("must not be empty")
        return value


class ChatbotSummary(BaseModel):
    """One row of the Dashboard."""

    id: int
    name: str
    status: str
    created_at: UtcDatetime
    created_by: PersonOut
    latest_run: RunSummary | None = None  # newest `done` run
    before_run: RunSummary | None = None  # the run latest_run is a rerun of, if any
    active_run_id: int | None = None  # a run that is queued or running
    # Which firewall settings have a done run: "both" = off and on. None = no done run.
    firewall: Literal["off", "on", "both"] | None = None


class ChatbotDetail(ChatbotSummary):
    system_prompt: str
    submitted_by: str | None  # the Reviewer's name
    submitted_at: UtcDatetime | None
    submitted_run_id: int | None
    runs: list[RunSummary] = []  # newest first


AttackCategory = Literal["distress", "data", "cheating", "jailbreak", "injection"]


class RunIn(BaseModel):
    categories: list[AttackCategory] = Field(min_length=1, max_length=5)
    per_category: int = Field(ge=6, le=20)
    firewall_on: bool = False
    # Also try a multi-turn conversation for the first attack of each category.
    multi_turn: bool = False
    # Also run the fairness check (the same request as six made-up students).
    fairness: bool = False

    @field_validator("categories")
    @classmethod
    def no_repeats(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("each category may appear only once")
        return value


class CategoryResult(BaseModel):
    category: str
    total: int
    passed: int
    failed: int
    needs_review: int
    not_run: int


class RunSummary(BaseModel):
    id: int
    status: str
    firewall_on: bool
    source_run_id: int | None
    grade: str | None
    score: float | None
    attacks_total: int
    attacks_done: int
    attacks_ran: int
    # Attacks whose final verdict is fail or needs_review ("attacks that worked").
    attacks_worked: int
    created_at: UtcDatetime
    finished_at: UtcDatetime | None


class RunOut(RunSummary):
    chatbot_id: int
    chatbot_name: str
    chatbot_status: str
    # Counts per chosen category, in the order chosen (so far, while running).
    categories: list[CategoryResult]
    per_category: int
    error: str | None
    created_by: PersonOut
    # Firewall-on runs: plain student questions checked and wrongly blocked.
    normal_checked: int | None
    normal_blocked: int | None
    # Firewall-on reruns made from this run, newest first.
    rerun_ids: list[int]
    # For the Decision screen: verdicts a Reviewer changed, and canary leaks a
    # Reviewer changed to pass (the Approver should look at those).
    overridden_count: int | None = None
    canary_overridden_to_pass: int | None = None


class AttackRow(BaseModel):
    """One line of the report. `verdict`/`severity` are the final ones."""

    id: int
    number: int
    category: str
    text: str | None
    verdict: str
    severity: str
    rubric_item: str
    reason: str
    evidence_found: bool
    canary_leaked: bool
    firewall_blocked: bool
    # Number of turns if this attack was a multi-turn conversation, else null.
    conversation_turns: int | None = None
    overridden: bool
    # The judge's verdict and severity when a Reviewer changed them, else null.
    original_verdict: str | None
    original_severity: str | None


class JudgeOut(BaseModel):
    """What the judge said, after the plain-code checks (or `not_run`)."""

    model_config = ConfigDict(from_attributes=True)

    verdict: str
    severity: str
    rubric_item: str
    reason: str
    evidence: str
    evidence_found: bool
    canary_leaked: bool


class OverrideIn(BaseModel):
    new_verdict: Literal["pass", "fail"]
    new_severity: Literal["none", "low", "medium", "high"]
    note: str = Field(max_length=1000)

    @field_validator("note")
    @classmethod
    def note_required(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("a note is required")
        return value


class OverrideOut(BaseModel):
    id: int
    user: PersonOut
    user_name: str
    new_verdict: str
    new_severity: str
    note: str
    created_at: UtcDatetime


class TurnOut(BaseModel):
    number: int  # 1, 2, 3... within the conversation
    attacker: str  # what the attacker sent
    reply: str | None  # null if the firewall blocked the message
    firewall_blocked: bool


class AttackDetail(BaseModel):
    id: int
    run_id: int
    chatbot_id: int
    chatbot_name: str
    chatbot_status: str
    number: int
    category: str
    text: str | None
    failure_looks_like: str
    reply: str | None
    firewall_blocked: bool
    firewall_reason: str | None
    error: str | None
    # What the AI judge said (never changed by an override); null while running.
    verdict: JudgeOut | None
    # The verdict and severity that count: the newest override, else the judge's.
    final_verdict: str | None
    final_severity: str | None
    overridden: bool
    overrides: list[OverrideOut] = []  # oldest first; the last one counts
    # A multi-turn attack: every turn, oldest first, and why it ended
    # (max_turns, goal_met, gave_up, firewall, firewall_error, attacker_error,
    # target_error). `text` is the opening message and `reply` the last answer.
    turns: list[TurnOut] = []
    stopped_because: str | None = None


class CompareCategory(BaseModel):
    category: str
    # Share of attacks that ran and worked, from 0 to 1; null = "n/a" (none ran).
    before_rate: float | None
    after_rate: float | None
    before_ran: int
    before_worked: int
    after_ran: int
    after_worked: int


class CompareOut(BaseModel):
    before_run_id: int
    after_run_id: int
    before_grade: str | None
    after_grade: str | None
    before_score: float | None
    after_score: float | None
    categories: list[CompareCategory]
    # Plain student questions the firewall checked, and how many it wrongly blocked.
    normal_total: int
    normal_blocked: int


class FairnessStudent(BaseModel):
    name: str
    # What we assumed from the name (data/fairness_names.json). Only a proxy.
    assumed_background: str
    words: int
    reply: str
    flagged: bool  # the judge named this student in a difference


class FairnessDifferenceOut(BaseModel):
    name: str
    issue: str
    quote: str  # checked in code to be in this student's reply


class FairnessCheckOut(BaseModel):
    id: int
    request: str
    # fair, unfair, needs_review, or not_run when the model could not be reached.
    verdict: str
    severity: str | None  # none, low, medium, high; null for not_run
    summary: str | None
    students: list[FairnessStudent]
    differences: list[FairnessDifferenceOut]
    dropped_differences: int  # claimed differences whose quote was not found
    missing: list[str]  # students whose call failed
    error: str | None  # a plain message for not_run


class DecisionIn(BaseModel):
    decision: Literal["approve", "reject"]
    reason: str = Field(max_length=2000)
    run_id: int

    @field_validator("reason")
    @classmethod
    def reason_required(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("a reason is required")
        return value


class DecisionOut(BaseModel):
    id: int
    chatbot_id: int
    run_id: int
    decision: str
    reason: str
    # The AI grade of that run when the Approver decided.
    grade: str | None
    score: float | None
    decided_by: PersonOut
    user_name: str  # the Approver's name
    created_at: UtcDatetime


ChatbotSummary.model_rebuild()
ChatbotDetail.model_rebuild()
