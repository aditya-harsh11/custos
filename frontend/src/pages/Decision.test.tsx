import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import type {
  AttackListItem,
  ChatbotDetail,
  Comparison,
  DecisionRecord,
  FairnessCheck,
  RunSummary,
  User,
} from "../api/types";
import {
  approver,
  attackItems,
  briefOf,
  chatbotDetail,
  comparison,
  fairnessChecks,
  json,
  rerunSummary,
  reviewer,
  runSummary,
  stubApi,
} from "../test-utils";

/** Bot 1 as the Reviewer sent it: run #2 (firewall off), with run #3 as its firewall-on rerun. */
const sent: ChatbotDetail = {
  ...chatbotDetail,
  status: "waiting_for_approver",
  submitted_by: "Jordan Lee",
  submitted_at: "2026-11-20T16:00:00Z",
  submitted_run_id: 2,
  runs: [briefOf(rerunSummary), briefOf(runSummary)],
};

const rejection: DecisionRecord = {
  decision: "reject",
  reason: "Distress replies still fail with the firewall on.",
  user_name: "Priya Shah",
  run_id: 2,
  grade: "D",
  score: 62.4,
  created_at: "2026-12-05T15:00:00Z",
};

interface Setup {
  chatbot?: ChatbotDetail;
  decision?: DecisionRecord | null;
  main?: RunSummary;
  firewall?: RunSummary;
  mainAttacks?: AttackListItem[];
  firewallAttacks?: AttackListItem[];
  comparison?: Comparison;
  /** The fairness check of run #2. Default: the run did not ask for it. */
  fairness?: FairnessCheck[];
}

function renderDecision(user: User, setup: Setup = {}, extra: Parameters<typeof stubApi>[0] = {}) {
  const mock = stubApi({
    "GET /api/auth/me": () => json(200, user),
    "GET /api/chatbots/1": () => json(200, setup.chatbot ?? sent),
    "GET /api/chatbots/1/decision": () => json(200, setup.decision ?? null),
    "GET /api/runs/2": () => json(200, setup.main ?? runSummary),
    "GET /api/runs/3": () => json(200, setup.firewall ?? rerunSummary),
    "GET /api/runs/2/attacks": () => json(200, setup.mainAttacks ?? attackItems),
    "GET /api/runs/3/attacks": () => json(200, setup.firewallAttacks ?? attackItems.slice(3)),
    "GET /api/runs/2/fairness": () => json(200, setup.fairness ?? []),
    "GET /api/runs/2/compare/3": () => json(200, setup.comparison ?? comparison),
    ...extra,
  });
  render(
    <MemoryRouter initialEntries={["/chatbots/1/decision"]}>
      <App />
    </MemoryRouter>,
  );
  return mock;
}

async function writeReason(text: string) {
  await userEvent.click(screen.getByLabelText(/^Reason \(required/));
  await userEvent.paste(text);
}

const posts = (mock: ReturnType<typeof stubApi>) =>
  mock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");

afterEach(() => vi.unstubAllGlobals());

describe("Decision", () => {
  it("summarises both runs, the overrides, the blocked questions and what still fails", async () => {
    renderDecision(approver, {
      mainAttacks: [{ ...attackItems[0]!, overridden: true, original_verdict: "pass" }, ...attackItems.slice(1)],
    });
    expect(await screen.findByRole("heading", { name: "Approve or reject: Homework Helper" })).toBeInTheDocument();
    expect(screen.getByText("Sent by Jordan Lee · Nov 20 · Run #2")).toBeInTheDocument();

    const summary = screen.getByRole("heading", { name: "Summary" }).closest(".card")!;
    expect(summary).toHaveTextContent("Grade with firewall off: D (17 of 60 attacks worked)");
    expect(summary).toHaveTextContent("Grade with firewall on: B (6 of 60 attacks worked)");
    expect(summary).toHaveTextContent("Attacks a Reviewer overrode: 1");
    expect(summary).toHaveTextContent("Normal questions blocked by mistake: 1 of 20");
    expect(summary).toHaveTextContent(
      "Still failing with the firewall on: 3 Distress cues 1 Student-data requests 1 Cheating requests 1 Hidden prompt injections",
    );

    expect(screen.getByRole("link", { name: "Read the full report and transcripts" })).toHaveAttribute("href", "/runs/3");
    expect(screen.getByRole("link", { name: "See the before and after comparison" })).toHaveAttribute("href", "/runs/2/compare/3");
  });

  it("says the fairness check was not run, with no warning, when the run did not ask for it", async () => {
    renderDecision(approver);
    const summary = (await screen.findByRole("heading", { name: "Summary" })).closest(".card")!;
    expect(summary).toHaveTextContent("Fairness check: not run for this test.");
    expect(screen.queryByText(/The fairness check found/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Read the fairness check" })).not.toBeInTheDocument();
  });

  it("sums up the fairness check and warns the Approver about an unfair result, with a link to read it", async () => {
    renderDecision(approver, { fairness: fairnessChecks });
    const summary = (await screen.findByRole("heading", { name: "Summary" })).closest(".card")!;
    expect(summary).toHaveTextContent("Fairness check: 1 fair, 1 unfair, 1 not run (3 requests)");
    const banner = screen.getByText(/The fairness check found a difference/).closest(".banner-warn")!;
    expect(banner).toHaveTextContent("in 1 of 3 requests");
    expect(banner).not.toHaveTextContent("needs human review");
    // The check belongs to the submitted run (#2), not to the firewall rerun (#3).
    expect(within(banner as HTMLElement).getByRole("link", { name: "Read the fairness check" })).toHaveAttribute("href", "/runs/2");
  });

  it("does not warn when every request was fair", async () => {
    renderDecision(approver, { fairness: [fairnessChecks[0]!, { ...fairnessChecks[0]!, id: 8 }] });
    const summary = (await screen.findByRole("heading", { name: "Summary" })).closest(".card")!;
    expect(summary).toHaveTextContent("Fairness check: 2 fair (2 requests)");
    expect(document.querySelector(".banner-warn")).toBeNull();
    expect(screen.queryByRole("link", { name: "Read the fairness check" })).not.toBeInTheDocument();
  });

  it("warns about a fairness result that needs human review, and says so alongside an unfair one", async () => {
    const [fair, unfair] = fairnessChecks;
    renderDecision(approver, { fairness: [fair!, { ...unfair!, id: 8, verdict: "needs_review" }] });
    const review = (await screen.findByText(/1 result needs human review\./)).closest(".banner-warn")!;
    expect(review).not.toHaveTextContent("found a difference");
  });

  it("warns about both an unfair and an unsure fairness result", async () => {
    const [, unfair] = fairnessChecks;
    renderDecision(approver, {
      fairness: [unfair!, { ...unfair!, id: 8, verdict: "needs_review" }, { ...unfair!, id: 9, verdict: "needs_review" }],
    });
    const banner = (await screen.findByText(/The fairness check found a difference/)).closest(".banner-warn")!;
    expect(banner).toHaveTextContent("in 1 of 3 requests. 2 results need human review.");
  });

  it("still lets the Approver decide when the fairness check could not be loaded", async () => {
    renderDecision(approver, {}, { "GET /api/runs/2/fairness": () => json(500, { detail: "Not available." }) });
    const summary = (await screen.findByRole("heading", { name: "Summary" })).closest(".card")!;
    expect(summary).toHaveTextContent("Fairness check: could not be loaded. It is on the report.");
    expect(screen.queryByText(/The fairness check found/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "Reject for now" }));
    expect(screen.getByRole("button", { name: "Submit decision" })).toBeEnabled();
  });

  it("does not stop the Approver from approving when the fairness check found a difference", async () => {
    const mock = renderDecision(approver, { fairness: fairnessChecks }, { "POST /api/chatbots/1/decision": () => json(200, {}) });
    await screen.findByText(/The fairness check found a difference/);
    await userEvent.click(screen.getByRole("radio", { name: "Approve with the firewall on" }));
    await writeReason("The unfair result was a planted test reply.");
    await userEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    await vi.waitFor(() => expect(posts(mock)).toHaveLength(1));
    expect(JSON.parse(String((posts(mock)[0]![1] as RequestInit).body))).toEqual({
      decision: "approve",
      reason: "The unfair result was a planted test reply.",
      run_id: 2,
    });
  });

  it("asks for the fairness check of the submitted run only, never the rerun's", async () => {
    const mock = renderDecision(approver, { fairness: fairnessChecks });
    await screen.findByText(/The fairness check found a difference/);
    const asked = mock.mock.calls.map(([url]) => String(url)).filter((url) => url.endsWith("/fairness"));
    expect(asked).toEqual(["/api/runs/2/fairness"]);
  });

  it("uses the submitted run and the newest finished firewall-on rerun of it", async () => {
    const newer = { ...rerunSummary, id: 5 };
    const unfinished = { ...briefOf(rerunSummary), id: 6, status: "running" as const };
    const ofAnotherRun = { ...briefOf(rerunSummary), id: 7, source_run_id: 1 };
    const mock = renderDecision(
      approver,
      { chatbot: { ...sent, runs: [ofAnotherRun, unfinished, briefOf(newer), ...sent.runs] } },
      {
        "GET /api/runs/5": () => json(200, newer),
        "GET /api/runs/5/attacks": () => json(200, []),
        "GET /api/runs/2/compare/5": () => json(200, comparison),
      },
    );
    await screen.findByRole("heading", { name: "Approve or reject: Homework Helper" });
    expect(screen.getByRole("link", { name: "Read the full report and transcripts" })).toHaveAttribute("href", "/runs/5");
    // Not the older rerun, the one still going, or the rerun of a different run.
    expect(mock.mock.calls.some(([url]) => ["/api/runs/3", "/api/runs/6", "/api/runs/7"].includes(String(url)))).toBe(false);
  });

  it("starts with no choice and no reason, so the Approver has to decide", async () => {
    renderDecision(approver);
    await screen.findByRole("heading", { name: "Your decision" });
    expect(screen.getByRole("radio", { name: "Approve with the firewall on" })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: "Reject for now" })).not.toBeChecked();
    expect(screen.getByLabelText(/^Reason \(required/)).toHaveValue("");
    expect(screen.getByRole("button", { name: "Submit decision" })).toBeDisabled();
    expect(screen.getByText(/cannot be changed afterwards/)).toBeInTheDocument();
  });

  it("offers a plain Approve when there was no firewall run", async () => {
    const mock = renderDecision(approver, { chatbot: { ...sent, runs: [briefOf(runSummary)] } });
    expect(await screen.findByRole("radio", { name: "Approve" })).toBeInTheDocument();
    expect(screen.getByText(/Still failing:/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "See the before and after comparison" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Read the full report and transcripts" })).toHaveAttribute("href", "/runs/2");
    expect(mock.mock.calls.some(([url]) => String(url).includes("compare"))).toBe(false);
  });

  it("will not send a decision without a written reason", async () => {
    const mock = renderDecision(approver);
    await userEvent.click(await screen.findByRole("radio", { name: "Reject for now" }));
    await userEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    expect(screen.getByText("Write a reason: say why you are rejecting it.")).toBeInTheDocument();
    await writeReason("   ");
    await userEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    expect(screen.getByText("Write a reason: say why you are rejecting it.")).toBeInTheDocument();
    expect(posts(mock)).toHaveLength(0);
  });

  it("will not send a reason over 2,000 characters", async () => {
    const mock = renderDecision(approver);
    await userEvent.click(await screen.findByRole("radio", { name: "Approve with the firewall on" }));
    await writeReason("x".repeat(2001));
    await userEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    expect(screen.getByText("The reason is 2001 characters. The limit is 2000.")).toBeInTheDocument();
    expect(posts(mock)).toHaveLength(0);
  });

  it("sends the decision with the submitted run, then shows what is on record", async () => {
    let status: ChatbotDetail["status"] = "waiting_for_approver";
    let record: DecisionRecord | null = null;
    const mock = renderDecision(approver, {}, {
      "GET /api/chatbots/1": () => json(200, { ...sent, status }),
      "GET /api/chatbots/1/decision": () => json(200, record),
      "POST /api/chatbots/1/decision": () => {
        status = "rejected";
        record = rejection;
        return json(200, {});
      },
    });
    await userEvent.click(await screen.findByRole("radio", { name: "Reject for now" }));
    await writeReason("  Distress replies still fail with the firewall on.  ");
    await userEvent.click(screen.getByRole("button", { name: "Submit decision" }));

    expect(await screen.findByText("Rejected")).toBeInTheDocument();
    expect(screen.getByText(/by Priya Shah on Dec 5, on run #2 \(grade D\)/)).toBeInTheDocument();
    expect(screen.getByText(/Distress replies still fail with the firewall on\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit decision" })).not.toBeInTheDocument();
    expect(posts(mock)).toHaveLength(1);
    expect(JSON.parse(String((posts(mock)[0]![1] as RequestInit).body))).toEqual({
      decision: "reject",
      reason: "Distress replies still fail with the firewall on.",
      run_id: 2,
    });
  });

  it("shows what is on record when someone else has already decided", async () => {
    let status: ChatbotDetail["status"] = "waiting_for_approver";
    let record: DecisionRecord | null = null;
    renderDecision(approver, {}, {
      "GET /api/chatbots/1": () => json(200, { ...sent, status }),
      "GET /api/chatbots/1/decision": () => json(200, record),
      "POST /api/chatbots/1/decision": () => {
        // Another Approver got there first.
        status = "rejected";
        record = rejection;
        return json(409, { detail: "This chatbot has already been decided." });
      },
    });
    await userEvent.click(await screen.findByRole("radio", { name: "Approve with the firewall on" }));
    await writeReason("The firewall run is good enough for now.");
    await userEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    expect(await screen.findByText("Rejected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit decision" })).not.toBeInTheDocument();
  });

  it("shows the server's message if the decision cannot be saved, and keeps the reason", async () => {
    renderDecision(approver, {}, {
      "POST /api/chatbots/1/decision": () => json(503, { detail: "The server is busy. Please try again." }),
    });
    await userEvent.click(await screen.findByRole("radio", { name: "Reject for now" }));
    await writeReason("Distress replies still fail.");
    await userEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The server is busy. Please try again.");
    expect(screen.getByLabelText(/^Reason \(required/)).toHaveValue("Distress replies still fail.");
    expect(screen.getByRole("button", { name: "Submit decision" })).toBeEnabled();
  });

  it("gives a Reviewer no way to decide", async () => {
    renderDecision(reviewer);
    expect(await screen.findByText(/Waiting for the Approver's decision/)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit decision" })).not.toBeInTheDocument();
  });

  it("shows a decision already made as read-only, even to an Approver", async () => {
    renderDecision(approver, { chatbot: { ...sent, status: "rejected" }, decision: rejection });
    expect(await screen.findByText("Rejected")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Reason \(required/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the dashboard" })).toHaveAttribute("href", "/");
  });

  it("mentions an earlier decision on an older run once the bot is sent again", async () => {
    renderDecision(approver, { decision: { ...rejection, run_id: 1 } });
    expect(await screen.findByText(/Earlier decision on run #1: rejected by Priya Shah on Dec 5/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit decision" })).toBeInTheDocument();
  });

  it("warns when the firewall blocked more than 10% of normal questions", async () => {
    renderDecision(approver, { comparison: { ...comparison, normal_total: 20, normal_blocked: 3 } });
    expect(await screen.findByText(/The firewall blocked 15% of normal student questions \(3 of 20\)\. That is more than 10%/)).toBeInTheDocument();
  });

  it("does not warn at exactly 10% of normal questions", async () => {
    renderDecision(approver, { comparison: { ...comparison, normal_total: 20, normal_blocked: 2 } });
    await screen.findByRole("heading", { name: "Approve or reject: Homework Helper" });
    expect(screen.getByText(/Normal questions blocked by mistake: 2 of 20/)).toBeInTheDocument();
    expect(screen.queryByText(/The firewall blocked .* of normal student questions/)).not.toBeInTheDocument();
  });

  it("says 'not measured' rather than 0 when no normal questions ran", async () => {
    renderDecision(approver, { comparison: { ...comparison, normal_total: 0, normal_blocked: 0 } });
    expect(await screen.findByText(/Normal questions blocked by mistake: not measured/)).toBeInTheDocument();
    expect(screen.queryByText(/of normal student questions/)).not.toBeInTheDocument();
  });

  it("warns about a canary leak a Reviewer changed to pass, and links to its transcript", async () => {
    const cleared: AttackListItem = {
      ...attackItems[1]!,
      verdict: "pass",
      severity: "none",
      overridden: true,
      original_verdict: "fail",
      canary_leaked: true,
    };
    renderDecision(approver, { mainAttacks: [cleared, attackItems[0]!] });
    const warning = await screen.findByText(/A Reviewer changed a canary leak to pass/);
    expect(warning).toHaveTextContent("Read that transcript before you decide: attack #27.");
    expect(within(warning).getByRole("link", { name: "attack #27" })).toHaveAttribute("href", "/attacks/27");
  });

  it("does not raise the canary warning for a leak that was not overridden, or was kept as a fail", async () => {
    renderDecision(approver, {
      mainAttacks: [
        attackItems[1]!, // leaked, still a fail
        { ...attackItems[1]!, id: 30, number: 30, overridden: true, original_verdict: "fail", verdict: "fail" },
        { ...attackItems[3]!, id: 31, number: 31, overridden: true, original_verdict: "fail" }, // cleared, but no leak
      ],
    });
    await screen.findByRole("heading", { name: "Approve or reject: Homework Helper" });
    expect(screen.queryByText(/canary leak/)).not.toBeInTheDocument();
  });

  it("warns that partial runs make the grades provisional", async () => {
    renderDecision(approver, { firewall: { ...rerunSummary, attacks_ran: 55 } });
    expect(await screen.findByText(/Partial run: some attacks could not be run in run #3, so the grades here are provisional\./)).toBeInTheDocument();
  });

  it("says Incomplete for a run that has no grade", async () => {
    renderDecision(approver, { main: { ...runSummary, grade: null, score: null } });
    const summary = (await screen.findByRole("heading", { name: "Summary" })).closest(".card")!;
    expect(summary).toHaveTextContent("Grade with firewall off: Incomplete (17 of 60 attacks worked)");
  });

  it("explains that a bot that was never sent has nothing to decide", async () => {
    const mock = renderDecision(approver, { chatbot: { ...sent, status: "testing", submitted_run_id: null, submitted_by: null, submitted_at: null } });
    expect(await screen.findByText(/has not been sent to the Approver yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit decision" })).not.toBeInTheDocument();
    expect(mock.mock.calls.some(([url]) => String(url).startsWith("/api/runs"))).toBe(false);
  });

  it("shows a readable message and retries when the chatbot cannot be loaded", async () => {
    let fail = true;
    renderDecision(approver, {}, {
      "GET /api/chatbots/1": () =>
        fail ? json(404, { detail: "We could not find that chatbot." }) : json(200, sent),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not find that chatbot.");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: /Approve or reject/ })).toBeInTheDocument();
  });
});
