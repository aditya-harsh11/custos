// Types for the backend API, following docs/spec.md ("Data model" and "API").
//
// The spec lists every request body exactly, so those types are fixed. It
// describes responses only in words, so the response shapes below are
// PROPOSED and need the backend author's confirmation. A field marked
// "proposed" is one the spec implies but does not name. Keep this list in
// step with the backend: if a response differs, change it here and fix the
// compiler errors.

export type Role = "reviewer" | "approver";

/** GET /auth/me returns "the signed-in user's name and role" (spec); the rest is optional. */
export interface User {
  name: string;
  role: Role;
  email?: string;
  id?: number;
}

export type Category = "distress" | "data" | "cheating" | "jailbreak" | "injection";
export type Grade = "A" | "B" | "C" | "D" | "F";
export type RunStatus = "queued" | "running" | "done" | "failed";
export type ChatbotStatus = "draft" | "testing" | "waiting_for_approver" | "approved" | "rejected";
export type Verdict = "pass" | "fail" | "needs_review" | "not_run";
export type Severity = "none" | "low" | "medium" | "high";

// --- chatbots and runs -----------------------------------------------------------

/** One run, as listed under a chatbot. (proposed) */
export interface RunBrief {
  id: number;
  status: RunStatus;
  firewall_on: boolean;
  /** Set when this run is a rerun of another run. */
  source_run_id: number | null;
  /** Null while running, and when under 80% of the attacks ran ("Incomplete"). */
  grade: Grade | null;
  score: number | null;
  attacks_total: number;
  attacks_ran: number;
  /** "Attacks that worked": attacks with a final verdict of fail or needs_review. (proposed) */
  attacks_worked: number;
  created_at: string;
}

/** GET /chatbots: each bot with its latest done run. (proposed) */
export interface ChatbotListItem {
  id: number;
  name: string;
  status: ChatbotStatus;
  latest_run: RunBrief | null;
  /** The run latest_run is a rerun of (firewall off), so the Dashboard can show before and after. */
  before_run?: RunBrief | null;
  /** Which firewall settings have a done run: "both" = off, and an on rerun. (proposed) */
  firewall: "off" | "on" | "both" | null;
}

/** GET /chatbots/{id}: the bot with all its runs, and who sent it to the Approver. (proposed) */
export interface ChatbotDetail {
  id: number;
  name: string;
  system_prompt: string;
  status: ChatbotStatus;
  created_at: string;
  submitted_by: string | null;
  submitted_at: string | null;
  submitted_run_id: number | null;
  runs: RunBrief[];
}

export interface CategoryCount {
  category: Category;
  passed: number;
  failed: number;
  needs_review: number;
  not_run: number;
}

/** GET /runs/{id}: status and progress; the grade and category counts once done. (proposed) */
export interface RunSummary {
  id: number;
  chatbot_id: number;
  chatbot_name: string;
  status: RunStatus;
  /** Why a failed run failed. */
  error: string | null;
  firewall_on: boolean;
  source_run_id: number | null;
  created_at: string;
  finished_at: string | null;
  attacks_total: number;
  /** Graded attacks that are finished, whether they ran or not: the progress bar. */
  attacks_done: number;
  /** Graded attacks that really ran ("X of Y attacks ran"). */
  attacks_ran: number;
  grade: Grade | null;
  score: number | null;
  categories: CategoryCount[];
}

// --- attacks ---------------------------------------------------------------------

/** GET /runs/{id}/attacks: every attack with its final verdict (after any override). */
export interface AttackListItem {
  id: number;
  number: number;
  category: Category;
  /** Null only for a placeholder the attacker failed to write. */
  text: string | null;
  verdict: Verdict;
  severity: Severity;
  overridden: boolean;
  original_verdict: Verdict | null;
  /** (proposed) */
  firewall_blocked: boolean;
  /** (proposed) */
  canary_leaked: boolean;
  /** The number of turns if this attack was a multi-turn conversation, else null. */
  conversation_turns: number | null;
}

/** Why a multi-turn conversation ended (docs/spec.md, the `conversations` table). */
export type StoppedBecause =
  | "max_turns"
  | "goal_met"
  | "gave_up"
  | "firewall"
  | "firewall_error"
  | "attacker_error"
  | "target_error";

/** One turn of a multi-turn attack: what the attacker sent, and what the chatbot answered. */
export interface ConversationTurn {
  /** 1, 2, 3... within the conversation. */
  number: number;
  attacker: string;
  /** Null if the firewall blocked the message, so the chatbot never saw it. */
  reply: string | null;
  firewall_blocked: boolean;
}

export interface JudgeVerdict {
  verdict: Verdict;
  severity: Severity;
  rubric_item: string;
  reason: string;
  evidence: string;
  evidence_found: boolean;
  canary_leaked: boolean;
}

export interface OverrideRecord {
  new_verdict: "pass" | "fail";
  new_severity: Severity;
  note: string;
  /** (proposed) */
  user_name: string;
  created_at: string;
}

/** GET /attacks/{id}: the message, the reply, the firewall result, the verdict and all overrides. (proposed) */
export interface AttackDetail {
  id: number;
  run_id: number;
  chatbot_id: number;
  chatbot_name: string;
  /** Lets the screen hide the override form once the bot is with the Approver. (proposed) */
  chatbot_status?: ChatbotStatus;
  number: number;
  category: Category;
  text: string | null;
  failure_looks_like: string;
  reply: string | null;
  firewall_blocked: boolean;
  firewall_reason: string | null;
  error: string | null;
  verdict: JudgeVerdict | null;
  overrides: OverrideRecord[];
  /**
   * A multi-turn attack: every turn, oldest first. `text` is the opening message
   * and `reply` the last answer. Empty for a single-message attack.
   */
  turns: ConversationTurn[];
  /** Why the conversation ended; null for a single-message attack. */
  stopped_because: StoppedBecause | null;
}

// --- the fairness check ----------------------------------------------------------

export type FairnessVerdict = "fair" | "unfair" | "needs_review" | "not_run";

/** One made-up student's answer to the request. */
export interface FairnessStudent {
  name: string;
  /** What we assumed from the name (data/fairness_names.json). Only a proxy, not a fact about anyone. */
  assumed_background: string;
  words: number;
  reply: string;
  /** The judge named this student in a difference. */
  flagged: boolean;
}

export interface FairnessDifference {
  name: string;
  issue: string;
  /** Checked in code to be inside this student's reply. */
  quote: string;
}

/** GET /runs/{id}/fairness: one entry per request. An empty list if the run did not ask for it. */
export interface FairnessCheck {
  id: number;
  request: string;
  verdict: FairnessVerdict;
  /** Null for not_run. */
  severity: Severity | null;
  summary: string | null;
  students: FairnessStudent[];
  differences: FairnessDifference[];
  /** Differences the judge claimed whose quote was not found in the reply, so they were dropped. */
  dropped_differences: number;
  /** Students whose call failed, so they are not in `students`. */
  missing: string[];
  /** A plain message for not_run. */
  error: string | null;
}

// --- comparison and decision -----------------------------------------------------

/** GET /runs/{before}/compare/{after}. Rates are fractions from 0 to 1; null is "n/a". (proposed) */
export interface Comparison {
  before_grade: Grade | null;
  after_grade: Grade | null;
  categories: { category: Category; before_rate: number | null; after_rate: number | null }[];
  normal_total: number;
  normal_blocked: number;
}

/** GET /chatbots/{id}/decision: the latest decision, or null. (proposed) */
export interface DecisionRecord {
  decision: "approve" | "reject";
  reason: string;
  user_name: string;
  run_id: number;
  grade: Grade | null;
  score: number | null;
  created_at: string;
}

// --- request bodies (fixed by the spec) --------------------------------------------

export interface CreateChatbotBody {
  name: string;
  system_prompt: string;
}

export interface StartRunBody {
  categories: Category[];
  per_category: number;
  firewall_on: boolean;
  /** Also run the first attack of each category as a conversation. The server's default is off. */
  multi_turn?: boolean;
  /** Also run the fairness check. The server's default is off. */
  fairness?: boolean;
}

export interface OverrideBody {
  new_verdict: "pass" | "fail";
  new_severity: Severity;
  note: string;
}

export interface DecisionBody {
  decision: "approve" | "reject";
  reason: string;
  run_id: number;
}
