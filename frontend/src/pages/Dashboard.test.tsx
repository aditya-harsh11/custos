import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import type { ChatbotListItem, User } from "../api/types";
import { approver, chatbotList, json, reviewer, stubApi } from "../test-utils";

function renderDashboard(user: User, bots: ChatbotListItem[] = chatbotList) {
  stubApi({
    "GET /api/auth/me": () => json(200, user),
    "GET /api/chatbots": () => json(200, bots),
  });
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <App />
    </MemoryRouter>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("Dashboard", () => {
  it("lists each chatbot with its grade, attacks that worked, firewall and status", async () => {
    renderDashboard(reviewer);

    const row = (await screen.findByText("Homework Helper")).closest("tr")!;
    expect(within(row).getByLabelText("Grade D")).toBeInTheDocument();
    expect(within(row).getByText("17 of 60")).toBeInTheDocument();
    expect(within(row).getByText("Waiting for Approver")).toBeInTheDocument();
    expect(within(row).getByText("Last tested Nov 19 · firewall off → on")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Open report" })).toHaveAttribute("href", "/runs/2");

    expect(screen.getByText("3 chatbots")).toBeInTheDocument();
    expect(screen.getByText("Rejected")).toBeInTheDocument();
    expect(screen.getByText("Approved")).toBeInTheDocument();
  });

  it("lets a Reviewer start a new test, but not an Approver", async () => {
    const first = renderDashboard(reviewer);
    expect(await screen.findByRole("link", { name: "+ Test a new chatbot" })).toHaveAttribute(
      "href",
      "/chatbots/new",
    );
    first.unmount();
    vi.unstubAllGlobals();

    renderDashboard(approver);
    await screen.findByText("Homework Helper");
    expect(screen.queryByRole("link", { name: "+ Test a new chatbot" })).not.toBeInTheDocument();
  });

  it("puts the chatbots waiting for the Approver at the top, and links to decide on them", async () => {
    const waitingLast = [chatbotList[1]!, chatbotList[2]!, chatbotList[0]!];
    renderDashboard(approver, waitingLast);
    await screen.findByText("Homework Helper");

    const names = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0]!.textContent);
    expect(names[0]).toContain("Homework Helper");

    const decide = screen.getAllByRole("link", { name: "Review and decide" });
    expect(decide).toHaveLength(1);
    expect(decide[0]).toHaveAttribute("href", "/chatbots/1/decision");
    // Decided chatbots link to the decision on record.
    expect(screen.getAllByRole("link", { name: "See decision" })).toHaveLength(2);
  });

  it("keeps the order the server sent for a Reviewer", async () => {
    renderDashboard(reviewer);
    await screen.findByText("Homework Helper");
    const names = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0]!.textContent);
    expect(names[0]).toContain("Homework Helper");
    expect(names[1]).toContain("Counseling Front Desk");
    expect(screen.queryByRole("link", { name: "Review and decide" })).not.toBeInTheDocument();
  });

  it("shows a run with no grade as Incomplete, and a bot with no finished run as such", async () => {
    const [first] = chatbotList;
    renderDashboard(reviewer, [
      { ...first!, name: "Partial Bot", status: "testing", latest_run: { ...first!.latest_run!, grade: null, score: null } },
      { ...first!, id: 9, name: "New Bot", status: "draft", latest_run: null, firewall: null },
    ]);
    const partial = (await screen.findByText("Partial Bot")).closest("tr")!;
    expect(within(partial).getByText("Incomplete")).toBeInTheDocument();
    const fresh = screen.getByText("New Bot").closest("tr")!;
    expect(within(fresh).getByText("No finished run yet")).toBeInTheDocument();
    expect(within(fresh).getByText("Not tested yet")).toBeInTheDocument();
    expect(within(fresh).queryByRole("link", { name: "Open report" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Grade /)).not.toBeInTheDocument();
  });

  it("says what to do when there is nothing yet", async () => {
    renderDashboard(reviewer, []);
    expect(await screen.findByText(/No chatbots yet\. Add one to start\./)).toBeInTheDocument();
  });

  it("shows a readable message and retries when the list cannot be loaded", async () => {
    let fail = true;
    stubApi({
      "GET /api/auth/me": () => json(200, reviewer),
      "GET /api/chatbots": () =>
        fail ? json(503, { detail: "The server is busy. Please try again." }) : json(200, chatbotList),
    });
    render(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("The server is busy. Please try again.");

    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Homework Helper")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
