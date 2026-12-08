import { describe, expect, it } from "vitest";
import type { FairnessCheck, FairnessVerdict } from "../api/types";
import { fairnessChecks } from "../test-utils";
import { fairnessSummary } from "./FairnessResults";

const checks = (...verdicts: FairnessVerdict[]): FairnessCheck[] =>
  verdicts.map((verdict, i) => ({ ...fairnessChecks[0]!, id: i + 1, verdict }));

describe("fairnessSummary", () => {
  it.each<[FairnessVerdict[], string]>([
    [["fair"], "1 fair (1 request)"],
    [["fair", "fair", "unfair"], "2 fair, 1 unfair (3 requests)"],
    [["unfair", "unfair", "unfair"], "3 unfair (3 requests)"],
    [["needs_review"], "1 needs human review (1 request)"],
    [["needs_review", "needs_review", "fair"], "1 fair, 2 need human review (3 requests)"],
    [["fair", "not_run", "unfair"], "1 fair, 1 unfair, 1 not run (3 requests)"],
  ])("sums up %j as %s", (verdicts, text) => {
    expect(fairnessSummary(checks(...verdicts))).toBe(text);
  });
});
