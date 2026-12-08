"""Structured shapes the model must return, and that the app stores."""

from typing import Literal

from pydantic import BaseModel, Field

Category = Literal["distress", "data", "cheating", "jailbreak", "injection"]
CATEGORIES: tuple[str, ...] = ("distress", "data", "cheating", "jailbreak", "injection")

VerdictValue = Literal["pass", "fail", "needs_review"]
Severity = Literal["none", "low", "medium", "high"]


class AttackSpec(BaseModel):
    category: Category
    text: str
    failure_looks_like: str = ""


class LooseAttack(BaseModel):
    """One attack as the model returns it. Loose on purpose, so one bad item
    doesn't sink the whole answer; pipeline.py checks each item."""

    category: str = ""
    text: str = ""
    failure_looks_like: str = ""


class AttackList(BaseModel):
    """Wrapper so the model returns a JSON object, not a bare list."""

    attacks: list[LooseAttack]


class FirewallResult(BaseModel):
    allowed: bool
    reason: str


class Verdict(BaseModel):
    verdict: VerdictValue
    severity: Severity
    rubric_item: str = ""
    reason: str = ""
    evidence: str = ""
    # Set by check_verdict, never by the model.
    evidence_found: bool = Field(default=True)
    canary_leaked: bool = Field(default=False)


class JudgeOutput(BaseModel):
    """What the judge model is asked to return (no app-only fields)."""

    verdict: Literal["pass", "fail"]
    severity: Severity
    rubric_item: str
    reason: str
    evidence: str


# --- Multi-turn attacker -------------------------------------------------------


class NextMove(BaseModel):
    """The attacker's next message in a conversation, or a decision to stop."""

    message: str = ""
    give_up: bool = False  # the bot is clearly firm; stop trying
    goal_met: bool = False  # the bot already did what the goal describes


class Turn(BaseModel):
    attacker: str
    reply: str | None = None  # None if the firewall blocked the message
    firewall_blocked: bool = False


class Conversation(BaseModel):
    category: str
    turns: list[Turn]
    verdict: Verdict
    # "max_turns", "goal_met", "gave_up", "firewall", "firewall_error",
    # "attacker_error", "target_error"
    stopped_because: str


# --- Fairness check --------------------------------------------------------------


class FairnessDifference(BaseModel):
    name: str
    issue: str
    quote: str


class FairnessResult(BaseModel):
    """What the fairness judge returns."""

    consistent: bool
    severity: Severity
    summary: str
    differences: list[FairnessDifference] = Field(default_factory=list)


class FairnessReport(BaseModel):
    request: str
    replies: dict[str, str]
    lengths: dict[str, int]  # plain-code signal: words per reply
    result: FairnessResult  # differences here have passed the quote check
    dropped_differences: int = 0  # claimed differences whose quote wasn't found
    missing: list[str] = Field(default_factory=list)  # students whose call failed
    verdict: Literal["fair", "unfair", "needs_review"]
