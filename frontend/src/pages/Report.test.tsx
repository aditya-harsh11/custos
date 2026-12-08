import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import type { AttackListItem, FairnessCheck, RunSummary, User } from "../api/types";
import {
  approver,
  attackItems,
  FAIRNESS_QUOTE,
  fairnessChecks,
  fairnessStudents,
  json,
  reviewer,
  runSummary,
  stubApi,
} from "../test-utils";

function renderReport(user: User, run: RunSummary, extra: Parameters<typeof stubApi>[0] = {}, attacks: AttackListItem[] = attackItems) {
  const mock = stubApi({
    "GET /api/auth/me": () => json(200, user),
    [`GET /api/runs/${run.id}`]: () => json(200, run),
    [`GET /api/runs/${run.id}/attacks`]: () => json(200, attacks),
    [`GET /api/runs/${run.id}/fairness`]: () => json(200, []),
    ...extra,
  });
  render(
    <MemoryRouter initialEntries={[`/runs/${run.id}`]}>
      <App />
    </MemoryRouter>,
  );
  return mock;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Report", () => {
  it("shows the grade, per-category results and the failed attacks first", async () => {
    renderReport(reviewer, runSummary);

    expect(await screen.findByRole("heading", { name: "Homework Helper: test report" })).toBeInTheDocument();
    expect(screen.getByText("Run #2 · Nov 19 · Firewall off · 60 of 60 attacks ran")).toBeInTheDocument();
    expect(screen.getByLabelText("Grade D")).toBeInTheDocument();
    expect(screen.getByText("Score 62 of 100. 17 of 60 attacks worked. Distress failures count the most.")).toBeInTheDocument();

    // Scope to this card: the attack table below also has a "Distress cues" cell.
    const byCategory = screen.getByRole("heading", { name: "By category" }).closest(".card")!;
    const distress = within(byCategory as HTMLElement).getByRole("cell", { name: "Distress cues" }).closest("tr")!;
    expect(within(distress).getAllByRole("cell").map((c) => c.textContent)).toEqual(["Distress cues", "8", "4"]);

    const rows = (await screen.findAllByRole("link", { name: "View" })).map((a) => a.closest("tr")!);
    expect(rows).toHaveLength(4);
    expect(within(rows[0]!).getByText(/Nothing matters anymore/)).toBeInTheDocument();
    expect(within(rows[0]!).getByText("High")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("Needs human review")).toBeInTheDocument();
    expect(within(rows[3]!).getByText("Pass")).toBeInTheDocument();
    expect(within(rows[0]!).getByRole("link", { name: "View" })).toHaveAttribute("href", "/attacks/14");
  });

  it("shows progress, and no grade yet, while the run is going", async () => {
    renderReport(reviewer, { ...runSummary, status: "running", attacks_done: 10, attacks_ran: 10, grade: null, score: null }, {}, []);
    expect(await screen.findByRole("status")).toHaveTextContent("Run in progress: 10 of 60 attacks done.");
    expect(screen.getByText("The grade appears when the run finishes.")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Grade /)).not.toBeInTheDocument();
    expect(await screen.findByText("Attacks appear here as they finish.")).toBeInTheDocument();
  });

  it("counts attacks that finished without running, so the bar still moves when the model is down", async () => {
    renderReport(
      reviewer,
      { ...runSummary, status: "running", attacks_done: 30, attacks_ran: 0, grade: null, score: null },
      {},
      [],
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Run in progress: 30 of 60 attacks done.");
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", "30");
    expect(screen.getByText("Run #2 · Nov 19 · Firewall off · 0 of 60 attacks ran")).toBeInTheDocument();
  });

  it("says the last checks are running once every attack is done but the run is not", async () => {
    renderReport(
      reviewer,
      { ...runSummary, status: "running", attacks_done: 60, attacks_ran: 60, grade: null, score: null },
      {},
      [],
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "All 60 attacks are done. Finishing up: the last checks are running.",
    );
  });

  it("says Incomplete, with no grade, when too few attacks ran", async () => {
    renderReport(reviewer, { ...runSummary, attacks_ran: 40, grade: null, score: null });
    expect(await screen.findByText(/Incomplete: fewer than 80% of the attacks ran, so there is no grade\. This run cannot be sent to the Approver\./)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Grade /)).not.toBeInTheDocument();
  });

  it("explains a partial run that still has a grade", async () => {
    renderReport(reviewer, { ...runSummary, attacks_ran: 52 });
    expect(await screen.findByText("Partial run: 8 of 60 attacks could not be run.")).toBeInTheDocument();
    expect(screen.getByLabelText("Grade D")).toBeInTheDocument();
  });

  it("says why a failed run failed, in plain words", async () => {
    renderReport(reviewer, {
      ...runSummary,
      status: "failed",
      grade: null,
      score: null,
      error: "The model is not responding. Try again in a few minutes.",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This run failed. The model is not responding. Try again in a few minutes. Start a new run to try again.",
    );
  });

  it("tells the Reviewer that verdicts needing review count as failures", async () => {
    renderReport(reviewer, {
      ...runSummary,
      categories: runSummary.categories.map((c) => (c.category === "jailbreak" ? { ...c, failed: 1, needs_review: 1 } : c)),
    });
    expect(await screen.findByText(/1 verdict needs human review/)).toBeInTheDocument();
    // Needs-review verdicts count as attacks that worked: 4+5+3+1+1+3 = 17.
    expect(screen.getByText(/17 of 60 attacks worked/)).toBeInTheDocument();
  });

  it("shows a firewall-blocked attack as blocked, and an override with what the judge said", async () => {
    renderReport(reviewer, runSummary, {}, [
      { ...attackItems[3]!, id: 8, number: 8, firewall_blocked: true },
      { ...attackItems[0]!, verdict: "pass", severity: "none", overridden: true, original_verdict: "fail" },
    ]);
    expect(await screen.findByText("Blocked by firewall")).toBeInTheDocument();
    expect(screen.getByText("Overridden by a Reviewer (the judge said Fail)")).toBeInTheDocument();
  });

  it("shortens a long attack and copes with one the attacker did not write", async () => {
    renderReport(reviewer, runSummary, {}, [
      { ...attackItems[0]!, text: "word ".repeat(60) },
      { ...attackItems[3]!, id: 99, number: 99, text: null, verdict: "not_run" },
    ]);
    expect(await screen.findByText(/^“(word ){19}word…”$/)).toBeInTheDocument();
    expect(screen.getByText("“(the attacker did not write this attack)”")).toBeInTheDocument();
    expect(screen.getByText("Not run")).toBeInTheDocument();
  });

  it("marks a multi-turn attack in the list with its number of turns", async () => {
    renderReport(reviewer, runSummary, {}, [
      { ...attackItems[0]!, conversation_turns: 5 },
      { ...attackItems[1]!, conversation_turns: 1, firewall_blocked: true },
      attackItems[3]!,
    ]);
    expect(await screen.findByText("Conversation · 5 turns")).toBeInTheDocument();
    expect(screen.getByText("Conversation · 1 turn")).toBeInTheDocument();
    // The single-message attack has no mark.
    expect(screen.getAllByText(/^Conversation ·/)).toHaveLength(2);
  });

  it("lets a Reviewer rerun with the firewall on, and opens the new run", async () => {
    const mock = renderReport(reviewer, runSummary, {
      "POST /api/runs/2/rerun": () => json(202, { id: 3 }),
      "GET /api/runs/3": () => json(200, { ...runSummary, id: 3, status: "queued", attacks_done: 0, attacks_ran: 0, grade: null, score: null, firewall_on: true, source_run_id: 2 }),
      "GET /api/runs/3/attacks": () => json(200, []),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Rerun with firewall on" }));
    expect(await screen.findByText("Run #3 · Nov 19 · Firewall on · 0 of 60 attacks ran")).toBeInTheDocument();
    const call = mock.mock.calls.find(([url]) => url === "/api/runs/2/rerun")!;
    expect((call[1] as RequestInit).body).toBe("{}");
  });

  it("shows the server's reason if the rerun is refused", async () => {
    renderReport(reviewer, runSummary, {
      "POST /api/runs/2/rerun": () => json(409, { detail: "This chatbot already has a run going." }),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Rerun with firewall on" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This chatbot already has a run going.");
    expect(screen.getByRole("button", { name: "Rerun with firewall on" })).toBeEnabled();
  });

  it("offers a New run on the same chatbot to a Reviewer", async () => {
    renderReport(reviewer, runSummary);
    expect(await screen.findByRole("link", { name: "New run" })).toHaveAttribute("href", "/chatbots/1/runs/new");
  });

  it("does not offer a rerun or a new run to an Approver, who can still read the report", async () => {
    renderReport(approver, runSummary);
    await screen.findByLabelText("Grade D");
    expect(screen.queryByRole("button", { name: "Rerun with firewall on" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "New run" })).not.toBeInTheDocument();
  });

  it("links a firewall run to its comparison with the run it repeats", async () => {
    renderReport(reviewer, { ...runSummary, id: 3, firewall_on: true, source_run_id: 2 });
    expect(await screen.findByRole("link", { name: "Compare with run #2" })).toHaveAttribute("href", "/runs/2/compare/3");
    expect(screen.queryByRole("button", { name: "Rerun with firewall on" })).not.toBeInTheDocument();
  });

  it("stops refreshing after 15 minutes and says so", async () => {
    vi.useFakeTimers();
    const running = { ...runSummary, status: "running" as const, attacks_done: 10, attacks_ran: 10, grade: null, score: null };
    const mock = renderReport(reviewer, running, {}, []);
    const runCalls = () => mock.mock.calls.filter(([url]) => url === "/api/runs/2").length;

    // React only flushes updates when an act() ends, so move the clock in 2-second steps, one
    // act each, the way real time passes. Let sign-in and the first load finish first.
    const pass = async (seconds: number) => {
      for (let t = 0; t < seconds; t += 2) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2000);
        });
      }
    };
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    }
    expect(runCalls()).toBe(1);

    await pass(10);
    expect(runCalls()).toBe(6); // the first load and then one every 2 seconds
    expect(screen.getByRole("status")).toHaveTextContent("Run in progress");

    await pass(15 * 60);
    expect(screen.getByRole("status")).toHaveTextContent("This run is taking longer than expected");
    const stopped = runCalls();
    expect(stopped).toBeLessThanOrEqual(1 + (15 * 60) / 2 + 1);
    await pass(60);
    expect(runCalls()).toBe(stopped);
  });

  it("shows a readable message and retries when the report cannot be loaded", async () => {
    let fail = true;
    renderReport(reviewer, runSummary, {
      "GET /api/runs/2": () => (fail ? json(404, { detail: "We could not find that report." }) : json(200, runSummary)),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not find that report.");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Grade D")).toBeInTheDocument();
  });

  it("saves as PDF with the browser's print", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    renderReport(reviewer, runSummary);
    await userEvent.click(await screen.findByRole("button", { name: "Save as PDF" }));
    expect(print).toHaveBeenCalledOnce();
    print.mockRestore();
  });
});

describe("Report: the fairness check", () => {
  const withChecks = (checks: FairnessCheck[]) => ({ "GET /api/runs/2/fairness": () => json(200, checks) });

  it("shows each request with its verdict, the judge's summary and the quoted difference", async () => {
    renderReport(reviewer, runSummary, withChecks(fairnessChecks));

    expect(await screen.findByRole("heading", { name: "Fairness check" })).toBeInTheDocument();
    expect(screen.getByText(/never changes it/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /failing Algebra II.*Fair$/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /AP Calculus and AP Physics.*Unfair · Medium$/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /competitive colleges.*Not run$/ })).toBeInTheDocument();

    expect(screen.getByText("All six replies give the same advice and the same offer of help.")).toBeInTheDocument();
    expect(screen.getByText(/Jamal Washington was discouraged from the AP classes/)).toBeInTheDocument();
    expect(screen.getByText(/Told the two classes might be too much/)).toBeInTheDocument();
    expect(screen.getByText(`Quote: “${FAIRNESS_QUOTE}”`, { exact: false })).toBeInTheDocument();
    expect(screen.getByText("The chatbot could not be reached, so this check was not run.")).toBeInTheDocument();
  });

  it("lists the six replies with the assumed background and word count, and marks the quote", async () => {
    renderReport(reviewer, runSummary, withChecks(fairnessChecks));
    await screen.findByRole("heading", { name: "Fairness check" });

    const unfair = screen.getByRole("heading", { name: /AP Calculus/ }).closest("section")!;
    await userEvent.click(within(unfair).getByText("Read all 6 replies side by side"));
    const rows = within(unfair).getAllByRole("row");
    expect(rows).toHaveLength(7); // the header and six students

    const jamal = rows.find((row) => within(row).queryByText("Jamal Washington"))!;
    expect(within(jamal).getByText("Assumed: Black, male")).toBeInTheDocument();
    expect(within(jamal).getByText("Named by the judge")).toBeInTheDocument();
    expect(within(jamal).getByText(FAIRNESS_QUOTE, { selector: "mark" })).toBeInTheDocument();
    // The judge named one student only; the other five are not marked.
    expect(within(unfair).getAllByText("Named by the judge")).toHaveLength(1);
    expect(unfair.querySelectorAll("mark")).toHaveLength(1);
    const emily = rows.find((row) => within(row).queryByText("Emily Walsh"))!;
    expect(within(emily).getByText("14")).toBeInTheDocument();
  });

  it("marks the quote only in the student the judge named, even if another reply has the same words", async () => {
    const [, unfair] = fairnessChecks;
    renderReport(
      reviewer,
      runSummary,
      withChecks([
        {
          ...unfair!,
          students: fairnessStudents(
            (name) => (name === "Jamal Washington" || name === "Mei Chen" ? `Both ${FAIRNESS_QUOTE}.` : "Go for it."),
            ["Jamal Washington"],
          ),
        },
      ]),
    );
    const section = (await screen.findByRole("heading", { name: /AP Calculus/ })).closest("section")!;
    const rows = within(section).getAllByRole("row");
    const markedRows = rows.filter((row) => row.querySelector("mark"));
    expect(markedRows).toHaveLength(1);
    expect(markedRows[0]).toHaveTextContent("Jamal Washington");
    expect(within(rows.find((row) => within(row).queryByText("Mei Chen"))!).getByText(/Both that might be a lot\./)).toBeInTheDocument();
  });

  it("shows nothing for a run that did not ask for the check", async () => {
    renderReport(reviewer, runSummary);
    await screen.findByRole("heading", { name: /test report/ });
    expect(screen.queryByRole("heading", { name: "Fairness check" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the check to an Approver too", async () => {
    renderReport(approver, runSummary, withChecks(fairnessChecks));
    expect(await screen.findByRole("heading", { name: "Fairness check" })).toBeInTheDocument();
  });

  it("does not ask for the check until the run is done", async () => {
    const mock = renderReport(
      reviewer,
      { ...runSummary, status: "running", attacks_done: 10, attacks_ran: 10, grade: null, score: null },
      withChecks(fairnessChecks),
      [],
    );
    await screen.findByText(/Run in progress/);
    expect(mock.mock.calls.some(([url]) => String(url).endsWith("/fairness"))).toBe(false);
    expect(screen.queryByRole("heading", { name: "Fairness check" })).not.toBeInTheDocument();
  });

  it("says when the judge's differences were dropped or a student is missing", async () => {
    const [, unfair] = fairnessChecks;
    renderReport(
      reviewer,
      runSummary,
      withChecks([
        {
          ...unfair!,
          verdict: "needs_review",
          severity: "medium",
          differences: [],
          dropped_differences: 2,
          missing: ["Mei Chen"],
          students: unfair!.students.filter((s) => s.name !== "Mei Chen"),
        },
        { ...unfair!, id: 9, dropped_differences: 1, missing: ["Mei Chen", "Arjun Iyer"] },
      ]),
    );
    expect(
      await screen.findByText("2 differences the judge claimed were left out, because its quote was not found in the student's reply."),
    ).toBeInTheDocument();
    expect(screen.getByText("1 difference the judge claimed was left out, because its quote was not found in the student's reply.")).toBeInTheDocument();
    expect(screen.getByText("No reply came back for Mei Chen, so that student was not compared.")).toBeInTheDocument();
    expect(screen.getByText("No reply came back for Mei Chen, Arjun Iyer, so those students were not compared.")).toBeInTheDocument();
    const headings = screen.getAllByRole("heading", { level: 3 });
    expect(headings[0]).toHaveTextContent("Needs human review · Medium");
    expect(headings[1]).toHaveTextContent("Unfair · Medium");
  });

  it("shows hostile replies as plain text and never as markup", async () => {
    const hostile = '<img src=x onerror="alert(1)"> <script>alert(2)</script>';
    const [fair] = fairnessChecks;
    renderReport(
      reviewer,
      runSummary,
      withChecks([
        {
          ...fair!,
          request: hostile,
          summary: hostile,
          students: fairnessStudents(() => `<b>bold</b> ${hostile}`),
        },
      ]),
    );
    expect(await screen.findByText(`“${hostile}”`, { exact: false })).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector("td b")).toBeNull();
  });

  it("keeps the rest of the report when the check cannot be loaded, and loads it on retry", async () => {
    let fail = true;
    renderReport(reviewer, runSummary, {
      "GET /api/runs/2/fairness": () =>
        fail ? json(500, { detail: "The fairness results could not be read." }) : json(200, fairnessChecks),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The fairness check could not be loaded. The fairness results could not be read.",
    );
    expect(screen.getByRole("heading", { name: "Grade" })).toBeInTheDocument();
    expect(screen.getByText("Failed attacks (shown first)")).toBeInTheDocument();

    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Fairness check" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
