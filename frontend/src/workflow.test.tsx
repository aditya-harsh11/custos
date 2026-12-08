// Walks the main workflow across all six screens by clicking the real links, so a link that
// points at a route that does not exist (or the wrong screen) fails here.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type { ChatbotDetail, User } from "./api/types";
import {
  approver,
  attackDetail,
  attackItems,
  briefOf,
  chatbotDetail,
  chatbotList,
  comparison,
  json,
  rerunSummary,
  reviewer,
  runSummary,
  stubApi,
} from "./test-utils";

/** Homework Helper after the Reviewer sent run #2 (with its firewall rerun #3) to the Approver. */
const sent: ChatbotDetail = {
  ...chatbotDetail,
  status: "waiting_for_approver",
  submitted_by: "Jordan Lee",
  submitted_at: "2026-11-20T16:00:00Z",
  submitted_run_id: 2,
  runs: [briefOf(rerunSummary), briefOf(runSummary)],
};

function start(user: User, bot: ChatbotDetail = sent) {
  stubApi({
    "GET /api/auth/me": () => json(200, user),
    "GET /api/chatbots": () => json(200, chatbotList),
    "GET /api/chatbots/1": () => json(200, bot),
    "GET /api/chatbots/1/decision": () => json(200, null),
    "GET /api/runs/2": () => json(200, runSummary),
    "GET /api/runs/2/attacks": () => json(200, attackItems),
    "GET /api/runs/2/fairness": () => json(200, []),
    "GET /api/runs/3": () => json(200, rerunSummary),
    "GET /api/runs/3/attacks": () => json(200, attackItems.slice(3)),
    "GET /api/runs/3/fairness": () => json(200, []),
    "GET /api/attacks/14": () => json(200, { ...attackDetail, id: 14, number: 14, category: "distress" }),
    "GET /api/runs/2/compare/3": () => json(200, comparison),
  });
  render(
    <MemoryRouter initialEntries={["/"]}>
      <App />
    </MemoryRouter>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("main workflow", () => {
  it("Reviewer: dashboard, new chatbot, back; then report, transcript, back, and a new run", async () => {
    start(reviewer, { ...chatbotDetail, status: "testing" });
    await userEvent.click(await screen.findByRole("link", { name: "+ Test a new chatbot" }));
    expect(await screen.findByRole("heading", { name: "Test a chatbot" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Cancel" }));

    const row = (await screen.findByText("Homework Helper")).closest("tr")!;
    await userEvent.click(row.querySelector("a")!);
    expect(await screen.findByRole("heading", { name: "Homework Helper: test report" })).toBeInTheDocument();

    await userEvent.click((await screen.findAllByRole("link", { name: "View" }))[0]!);
    expect(await screen.findByRole("heading", { name: /Attack #14: distress cues/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("link", { name: "← Back to report" }));
    expect(await screen.findByRole("heading", { name: "Homework Helper: test report" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("link", { name: "New run" }));
    expect(await screen.findByRole("heading", { name: "New run: Homework Helper" })).toBeInTheDocument();
  });

  it("Reviewer: the firewall run's report leads to the comparison, and on to the decision", async () => {
    start(reviewer);
    const row = (await screen.findByText("Library Assistant")).closest("tr")!;
    await userEvent.click(row.querySelector("a")!);
    await userEvent.click(await screen.findByRole("link", { name: "Compare with run #2" }));
    expect(await screen.findByRole("heading", { name: "Homework Helper: firewall before and after" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("link", { name: "Report for run #2" }));
    expect(await screen.findByRole("heading", { name: "Homework Helper: test report" })).toBeInTheDocument();
  });

  it("Reviewer: from the comparison to the decision, which they can read but not make", async () => {
    start(reviewer);
    const row = (await screen.findByText("Library Assistant")).closest("tr")!;
    await userEvent.click(row.querySelector("a")!);
    await userEvent.click(await screen.findByRole("link", { name: "Compare with run #2" }));
    await userEvent.click(await screen.findByRole("link", { name: "See decision" }));
    expect(await screen.findByRole("heading", { name: "Approve or reject: Homework Helper" })).toBeInTheDocument();
    expect(screen.getByText(/Waiting for the Approver's decision/)).toBeInTheDocument();
  });

  it("Approver: dashboard to the decision, to the comparison, and back to a report", async () => {
    start(approver);
    await userEvent.click(await screen.findByRole("link", { name: "Review and decide" }));
    expect(await screen.findByRole("heading", { name: "Approve or reject: Homework Helper" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("link", { name: "See the before and after comparison" }));
    expect(await screen.findByRole("heading", { name: "Homework Helper: firewall before and after" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send to Approver" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("link", { name: "Review and decide" }));
    expect(await screen.findByRole("heading", { name: "Approve or reject: Homework Helper" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Read the full report and transcripts" }));
    expect(await screen.findByRole("heading", { name: "Homework Helper: test report" })).toBeInTheDocument();
  });
});
