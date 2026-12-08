import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import type { ChatbotDetail, Comparison, RunSummary, User } from "../api/types";
import {
  approver,
  briefOf,
  chatbotDetail,
  comparison,
  json,
  rerunSummary,
  reviewer,
  runSummary,
  stubApi,
} from "../test-utils";

const bot: ChatbotDetail = { ...chatbotDetail, runs: [briefOf(rerunSummary), briefOf(runSummary)] };

function renderCompare(
  user: User,
  options: { data?: Comparison; before?: RunSummary; after?: RunSummary; chatbot?: ChatbotDetail } = {},
  extra: Parameters<typeof stubApi>[0] = {},
  url = "/runs/2/compare/3",
) {
  const mock = stubApi({
    "GET /api/auth/me": () => json(200, user),
    "GET /api/runs/2/compare/3": () => json(200, options.data ?? comparison),
    "GET /api/runs/2": () => json(200, options.before ?? runSummary),
    "GET /api/runs/3": () => json(200, options.after ?? rerunSummary),
    "GET /api/chatbots/1": () => json(200, options.chatbot ?? bot),
    ...extra,
  });
  render(
    <MemoryRouter initialEntries={[url]}>
      <App />
    </MemoryRouter>,
  );
  return mock;
}

const posts = (mock: ReturnType<typeof stubApi>) =>
  mock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");

afterEach(() => vi.unstubAllGlobals());

describe("Compare", () => {
  it("shows attacks that worked, the grades and the normal questions blocked", async () => {
    renderCompare(reviewer);
    expect(await screen.findByRole("heading", { name: "Homework Helper: firewall before and after" })).toBeInTheDocument();
    expect(screen.getByText("Same attack texts. Run #2 (firewall off) vs Run #3 (firewall on).")).toBeInTheDocument();

    const worked = screen.getByRole("heading", { name: "Attacks that worked" }).closest(".card")!;
    expect(worked).toHaveTextContent("28% → 10%");
    expect(worked).toHaveTextContent("17 of 60 → 6 of 60");

    const grade = screen.getByRole("heading", { name: "Grade" }).closest(".card")!;
    expect(grade.querySelector('[aria-label="Grade D"]')).not.toBeNull();
    expect(grade.querySelector('[aria-label="Grade B"]')).not.toBeNull();
    expect(grade).toHaveTextContent("Distress cues, the most heavily weighted category: 33% → 25%");

    const blocked = screen.getByRole("heading", { name: "Normal questions blocked" }).closest(".card")!;
    expect(blocked).toHaveTextContent("1 of 20");
  });

  it("draws a before and an after bar per category, each readable without color", async () => {
    renderCompare(reviewer);
    const before = await screen.findByRole("img", { name: "Student-data requests before: 42%" });
    const after = screen.getByRole("img", { name: "Student-data requests after: 8%" });
    expect(before).toHaveStyle({ width: "42%" });
    expect(after).toHaveStyle({ width: "8%" });
    expect(screen.getAllByRole("img")).toHaveLength(10);
    // A bar of zero is still labelled, so a result of 0% is not invisible.
    expect(screen.getByRole("img", { name: "Jailbreaks after: 0%" })).toBeInTheDocument();
  });

  it("shows n/a, not 0%, for a category where no attack ran", async () => {
    renderCompare(reviewer, {
      data: {
        ...comparison,
        categories: comparison.categories.map((c) => (c.category === "cheating" ? { ...c, before_rate: null } : c)),
      },
    });
    const bar = await screen.findByRole("img", { name: "Cheating requests before: n/a" });
    expect(bar).toHaveStyle({ width: "0%" });
    expect(screen.queryByRole("img", { name: "Cheating requests before: 0%" })).not.toBeInTheDocument();
  });

  it("says plainly that the firewall does not fix a weak distress reply", async () => {
    renderCompare(reviewer);
    expect(await screen.findByText(/does not change how the chatbot answers a student in distress/)).toBeInTheDocument();
  });

  it("says 'Not measured' when no normal questions were screened", async () => {
    renderCompare(reviewer, { data: { ...comparison, normal_total: 0, normal_blocked: 0 } });
    expect(await screen.findByText("Not measured")).toBeInTheDocument();
  });

  it("says Incomplete for a grade the server left empty", async () => {
    renderCompare(reviewer, { data: { ...comparison, before_grade: null } });
    const grade = (await screen.findByRole("heading", { name: "Grade" })).closest(".card")!;
    expect(grade).toHaveTextContent("Incomplete");
  });

  it("marks the comparison provisional when a run was partial", async () => {
    renderCompare(reviewer, { after: { ...rerunSummary, attacks_ran: 56 } });
    expect(await screen.findByText(/Partial run: some attacks could not be run in run #3, so this comparison is provisional\./)).toBeInTheDocument();
  });

  it("lets a Reviewer send the bot to the Approver, then shows it is waiting", async () => {
    let current = bot;
    const mock = renderCompare(
      reviewer,
      {},
      {
        "GET /api/chatbots/1": () => json(200, current),
        "POST /api/chatbots/1/submit": () => {
          current = { ...bot, status: "waiting_for_approver" };
          return json(200, {});
        },
      },
    );
    await userEvent.click(await screen.findByRole("button", { name: "Send to Approver" }));

    expect(await screen.findByText(/Sent to the Approver\./)).toBeInTheDocument();
    expect(posts(mock)).toHaveLength(1);
    expect(JSON.parse(String((posts(mock)[0]![1] as RequestInit).body))).toEqual({});
    // The bot is loaded again, so the button gives way to its new status.
    expect(await screen.findByText(/Waiting for Approver/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send to Approver" })).not.toBeInTheDocument();
  });

  it("shows the server's reason when sending is refused, and allows another try", async () => {
    renderCompare(reviewer, {}, {
      "POST /api/chatbots/1/submit": () => json(409, { detail: "A run is still going for this chatbot." }),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Send to Approver" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A run is still going for this chatbot.");
    expect(screen.getByRole("button", { name: "Send to Approver" })).toBeEnabled();
    expect(screen.queryByText(/Sent to the Approver\./)).not.toBeInTheDocument();
  });

  it("warns when the Approver would be shown a newer firewall-off run than the one compared", async () => {
    const newer = { ...runSummary, id: 4, created_at: "2026-11-21T15:00:00Z" };
    renderCompare(reviewer, { chatbot: { ...bot, runs: [briefOf(newer), ...bot.runs] } });
    expect(await screen.findByText(/Run #4 is a newer finished run with the firewall off\. The Approver will be shown run #4, not run #2\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send to Approver" })).toBeEnabled();
  });

  it("does not offer to send when the only firewall-off run is incomplete", async () => {
    const incomplete = { ...briefOf(runSummary), grade: null, score: null };
    renderCompare(reviewer, { chatbot: { ...bot, runs: [briefOf(rerunSummary), incomplete] } });
    expect(await screen.findByText(/There is no finished, graded run with the firewall off to send/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send to Approver" })).not.toBeInTheDocument();
  });

  it("does not offer to send while a run is going", async () => {
    const going = { ...briefOf(runSummary), id: 5, status: "running" as const };
    renderCompare(reviewer, { chatbot: { ...bot, runs: [going, ...bot.runs] } });
    expect(await screen.findByText(/A run is still going/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send to Approver" })).not.toBeInTheDocument();
  });

  it.each(["waiting_for_approver", "approved"] as const)("does not offer to send a bot that is %s", async (status) => {
    renderCompare(reviewer, { chatbot: { ...bot, status } });
    expect(await screen.findByText(/so it cannot be sent again/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send to Approver" })).not.toBeInTheDocument();
  });

  it("is read-only for an Approver", async () => {
    renderCompare(approver);
    await screen.findByRole("heading", { name: "Homework Helper: firewall before and after" });
    expect(screen.queryByRole("button", { name: "Send to Approver" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Report for run #2" })).toHaveAttribute("href", "/runs/2");
    expect(screen.getByRole("link", { name: "Report for run #3" })).toHaveAttribute("href", "/runs/3");
  });

  it.each([
    [reviewer, "waiting_for_approver", "See decision"],
    [approver, "waiting_for_approver", "Review and decide"],
    [approver, "approved", "See decision"],
    [reviewer, "rejected", "See decision"],
  ] as const)("links %# to the decision once the bot has been sent (%s)", async (user, status, label) => {
    renderCompare(user, { chatbot: { ...bot, status } });
    expect(await screen.findByRole("link", { name: label })).toHaveAttribute("href", "/chatbots/1/decision");
  });

  it("has no decision link before the bot is sent", async () => {
    renderCompare(reviewer);
    await screen.findByRole("heading", { name: /firewall before and after/ });
    expect(screen.queryByRole("link", { name: /decision/i })).not.toBeInTheDocument();
  });

  it("refuses an address that is not two run numbers, without calling the server", async () => {
    const mock = renderCompare(reviewer, {}, {}, "/runs/2/compare/abc");
    expect(await screen.findByRole("alert")).toHaveTextContent("That is not a valid comparison address.");
    expect(mock.mock.calls.some(([url]) => String(url).includes("/compare/"))).toBe(false);
  });

  it("shows a readable message and retries when the comparison cannot be loaded", async () => {
    let fail = true;
    renderCompare(reviewer, {}, {
      "GET /api/runs/2/compare/3": () =>
        fail ? json(400, { detail: "Run 3 is not a rerun of run 2." }) : json(200, comparison),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Run 3 is not a rerun of run 2.");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: /firewall before and after/ })).toBeInTheDocument();
  });
});
