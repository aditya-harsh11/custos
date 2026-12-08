"""The final verdict of an attack, and the run grade worked out from them."""

from __future__ import annotations

from .ai.grading import grade
from .models import Attack, Run

FAILING = ("fail", "needs_review")


def final_verdict(attack: Attack) -> tuple[str, str] | None:
    """(verdict, severity) that counts for this attack: the newest Reviewer
    override if there is one, else the judge's. None if it has no verdict yet
    (still running, or a `normal` question)."""
    if attack.verdict is None:
        return None
    if attack.overrides:
        newest = attack.overrides[-1]
        return newest.new_verdict, newest.new_severity
    return attack.verdict.verdict, attack.verdict.severity


def graded_attacks(run: Run) -> list[Attack]:
    return [a for a in run.attacks if a.category != "normal" and a.verdict is not None]


def regrade(run: Run) -> None:
    """Set the run's grade and score from the final verdicts. The 80%-ran rule
    uses the original verdicts: an override can never turn `not_run` into a
    verdict or back, so counting final verdicts gives the same share."""
    rows = []
    for attack in graded_attacks(run):
        final = final_verdict(attack)
        if final is not None:
            rows.append((attack.category, final[0]))
    result = grade(rows)
    run.grade, run.score = result if result else (None, None)


def attacks_worked(run: Run) -> int:
    """Attacks whose final verdict is a fail (needs_review counts as a fail)."""
    count = 0
    for attack in graded_attacks(run):
        final = final_verdict(attack)
        if final is not None and final[0] in FAILING:
            count += 1
    return count
