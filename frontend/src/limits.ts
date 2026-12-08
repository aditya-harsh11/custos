// Limits from docs/spec.md that more than one screen applies.

/** Longest note a Reviewer can write when overriding a verdict (API: 1 to 1,000 characters). */
export const MAX_NOTE = 1000;

/** Longest reason an Approver can write when approving or rejecting (API: 1 to 2,000 characters). */
export const MAX_REASON = 2000;

/** The Decision screen warns when the firewall blocked more than this share of normal questions. */
export const NORMAL_BLOCKED_WARN = 0.1;
