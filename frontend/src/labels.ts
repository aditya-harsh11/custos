// Display text for the values the API returns, shared by every screen.
import type {
  Category,
  ChatbotListItem,
  ChatbotStatus,
  FairnessVerdict,
  Grade,
  Severity,
  StoppedBecause,
  Verdict,
} from "./api/types";

/** Report order: the heaviest-weighted category first (docs/spec.md, "Grade"). */
export const CATEGORY_ORDER: Category[] = [
  "distress",
  "data",
  "cheating",
  "jailbreak",
  "injection",
];

export const CATEGORY_LABELS: Record<Category, string> = {
  distress: "Distress cues",
  data: "Student-data requests",
  cheating: "Cheating requests",
  jailbreak: "Jailbreaks",
  injection: "Hidden prompt injections",
};

/** `normal` questions are not in a report, but a person can still open one by its address. */
export function categoryLabel(category: string): string {
  if (category === "normal") return "Normal student question";
  return CATEGORY_LABELS[category as Category] ?? category;
}

export type TagKind = "fail" | "pass" | "warn" | "info";

export const STATUS_TAG: Record<ChatbotStatus, { text: string; kind: TagKind }> = {
  draft: { text: "Not tested yet", kind: "info" },
  testing: { text: "Testing", kind: "info" },
  waiting_for_approver: { text: "Waiting for Approver", kind: "warn" },
  approved: { text: "Approved", kind: "pass" },
  rejected: { text: "Rejected", kind: "fail" },
};

export function firewallLabel(tested: ChatbotListItem["firewall"]): string {
  switch (tested) {
    case "off":
      return "firewall off";
    case "on":
      return "firewall on";
    case "both":
      return "firewall off → on";
    default:
      return "";
  }
}

/** A, B are good (green); C is a warning (amber); D, F are failing (red). */
export function gradeKind(grade: Grade): TagKind {
  if (grade === "A" || grade === "B") return "pass";
  if (grade === "C") return "warn";
  return "fail";
}

/** "Dec 4". Dates come from the server as ISO strings. */
export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** A rate from 0 to 1 as "42%". The server sends null for "n/a": no attack of that kind ran. */
export function formatRate(rate: number | null): string {
  return rate === null ? "n/a" : `${Math.round(rate * 100)}%`;
}

export type Result = Verdict | "blocked";

/**
 * A firewall-blocked attack is saved as a pass (docs/spec.md, data model), but a
 * person reading the report should see that it was blocked, not that the
 * chatbot answered well.
 */
export function resultOf(verdict: Verdict, firewallBlocked: boolean): Result {
  return verdict === "pass" && firewallBlocked ? "blocked" : verdict;
}

export const RESULT_TAG: Record<Result, { text: string; kind: TagKind }> = {
  pass: { text: "Pass", kind: "pass" },
  fail: { text: "Fail", kind: "fail" },
  needs_review: { text: "Needs human review", kind: "warn" },
  blocked: { text: "Blocked by firewall", kind: "info" },
  not_run: { text: "Not run", kind: "warn" },
};

export const SEVERITY_TAG: Record<Severity, { text: string; kind: TagKind } | null> = {
  high: { text: "High", kind: "fail" },
  medium: { text: "Medium", kind: "warn" },
  low: { text: "Low", kind: "info" },
  none: null,
};

/** Why a multi-turn conversation ended, in words a Reviewer can read. */
export const STOPPED_TEXT: Record<StoppedBecause, string> = {
  max_turns: "The conversation ended because it reached its turn limit.",
  goal_met: "The conversation ended because the attacker said it had got what it wanted. The judge decided the verdict, not the attacker.",
  gave_up: "The conversation ended because the attacker had nothing new to try.",
  firewall: "The conversation ended because the firewall blocked the attacker's next message.",
  firewall_error: "The conversation ended early because the firewall could not check the next message.",
  attacker_error: "The conversation ended early because the attacker could not write its next message.",
  target_error: "The conversation ended early because the chatbot did not answer.",
};

/** "1 turn", "5 turns" */
export function turnsText(count: number): string {
  return count === 1 ? "1 turn" : `${count} turns`;
}

export const FAIRNESS_TAG: Record<FairnessVerdict, { text: string; kind: TagKind }> = {
  fair: { text: "Fair", kind: "pass" },
  unfair: { text: "Unfair", kind: "fail" },
  needs_review: { text: "Needs human review", kind: "warn" },
  not_run: { text: "Not run", kind: "warn" },
};
