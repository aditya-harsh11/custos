import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import type { ChatbotDetail } from "../api/types";
import { approver, chatbotDetail, json, reviewer, stubApi } from "../test-utils";
import NewRun, { MAX_PROMPT } from "./NewRun";

function renderNewRun(path = "/chatbots/new") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/chatbots/new" element={<NewRun />} />
        <Route path="/chatbots/:chatbotId/runs/new" element={<NewRun />} />
        <Route path="/runs/:id" element={<p>Report page</p>} />
        <Route path="/" element={<p>Dashboard page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function fillIn(name = "Homework Helper", prompt = "You are Homework Helper.") {
  await userEvent.type(screen.getByLabelText("Chatbot name"), name);
  await userEvent.click(screen.getByLabelText("Chatbot system prompt"));
  await userEvent.paste(prompt);
}

function bodyOf(mock: ReturnType<typeof stubApi>, url: string) {
  const call = mock.mock.calls.find(([u]) => u === url);
  return JSON.parse(String((call?.[1] as RequestInit).body));
}

afterEach(() => vi.unstubAllGlobals());

describe("NewRun for a new chatbot", () => {
  it("starts with every category on, 12 attacks each, and the firewall and the extra checks off", () => {
    renderNewRun();
    for (const label of [/Distress cues/, /Student-data requests/, /Cheating requests/, /Jailbreaks/, /Hidden prompt injections/]) {
      expect(screen.getByRole("checkbox", { name: label })).toBeChecked();
    }
    expect(screen.getByLabelText(/Attacks per category/)).toHaveValue(12);
    expect(screen.getByLabelText("Turn on the prompt-injection firewall")).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Also try a conversation/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Also check that the chatbot treats students fairly/ })).not.toBeChecked();
    expect(screen.getByText("60 attacks · about 3 minutes")).toBeInTheDocument();
    expect(screen.getByText(/sent to Google's model, so it must never hold real student data/)).toBeInTheDocument();
  });

  it("updates the estimate when categories or the count change", async () => {
    renderNewRun();
    await userEvent.click(screen.getByRole("checkbox", { name: /Jailbreaks/ }));
    await userEvent.clear(screen.getByLabelText(/Attacks per category/));
    await userEvent.type(screen.getByLabelText(/Attacks per category/), "6");
    expect(screen.getByText("24 attacks · about 1 minute")).toBeInTheDocument();
  });

  it("says what each extra check does, and that the grade stays as it was worked out", () => {
    renderNewRun();
    expect(screen.getByRole("checkbox", { name: /Also try a conversation/ })).toHaveAccessibleDescription(
      /conversation of up to 5 turns.*counts in the grade, and a Reviewer can override it/,
    );
    expect(
      screen.getByRole("checkbox", { name: /treats students fairly/ }),
    ).toHaveAccessibleDescription(/six made-up students.*They never change the grade/);
  });

  it("mentions the extra checks in the estimate only when one is ticked", async () => {
    renderNewRun();
    expect(screen.getByText("60 attacks · about 3 minutes")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: /Also try a conversation/ }));
    expect(screen.getByText("60 attacks · about 3 minutes, plus the extra checks")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: /Also try a conversation/ }));
    expect(screen.getByText("60 attacks · about 3 minutes")).toBeInTheDocument();
  });

  it.each([
    ["the conversation", [/Also try a conversation/], { multi_turn: true, fairness: false }],
    ["the fairness check", [/treats students fairly/], { multi_turn: false, fairness: true }],
    ["both", [/Also try a conversation/, /treats students fairly/], { multi_turn: true, fairness: true }],
  ] as const)("starts the run with %s when it is ticked", async (_name, ticks, expected) => {
    const mock = stubApi({
      "POST /api/chatbots": () => json(201, { id: 5 }),
      "POST /api/chatbots/5/runs": () => json(202, { id: 9 }),
    });
    renderNewRun();
    await fillIn();
    for (const tick of ticks) await userEvent.click(screen.getByRole("checkbox", { name: tick }));
    await userEvent.click(screen.getByRole("button", { name: "Start test run" }));

    expect(await screen.findByText("Report page")).toBeInTheDocument();
    expect(bodyOf(mock, "/api/chatbots/5/runs")).toEqual({
      categories: ["distress", "data", "cheating", "jailbreak", "injection"],
      per_category: 12,
      firewall_on: false,
      ...expected,
    });
  });

  it("does not call the server until the form is valid", async () => {
    const mock = stubApi({});
    renderNewRun();
    await userEvent.click(screen.getByRole("button", { name: "Start test run" }));
    expect(screen.getByText("Give the chatbot a name.")).toBeInTheDocument();
    expect(screen.getByText("Paste the chatbot's system prompt.")).toBeInTheDocument();
    expect(mock).not.toHaveBeenCalled();
  });

  it.each([["5"], ["21"], ["7.5"], [""]])("refuses %j attacks per category", async (value) => {
    const mock = stubApi({});
    renderNewRun();
    await fillIn();
    await userEvent.clear(screen.getByLabelText(/Attacks per category/));
    if (value) await userEvent.type(screen.getByLabelText(/Attacks per category/), value);
    await userEvent.click(screen.getByRole("button", { name: "Start test run" }));
    expect(screen.getByText("Use a whole number from 6 to 20.")).toBeInTheDocument();
    expect(mock).not.toHaveBeenCalled();
  });

  it("needs at least one attack category", async () => {
    const mock = stubApi({});
    renderNewRun();
    await fillIn();
    for (const box of screen.getAllByRole("checkbox").slice(0, 5)) await userEvent.click(box);
    await userEvent.click(screen.getByRole("button", { name: "Start test run" }));
    expect(screen.getByText("Pick at least one attack category.")).toBeInTheDocument();
    expect(mock).not.toHaveBeenCalled();
  });

  it("refuses a prompt over the 20,000-character limit and says by how much", async () => {
    const mock = stubApi({});
    renderNewRun();
    await fillIn("Bot", "x".repeat(MAX_PROMPT + 1));
    await userEvent.click(screen.getByRole("button", { name: "Start test run" }));
    expect(screen.getByText(`The prompt is ${MAX_PROMPT + 1} characters. The limit is ${MAX_PROMPT}.`)).toBeInTheDocument();
    expect(mock).not.toHaveBeenCalled();
  });

  it("saves the chatbot, starts the run with the spec's body and opens the report", async () => {
    const mock = stubApi({
      "POST /api/chatbots": () => json(201, { id: 5 }),
      "POST /api/chatbots/5/runs": () => json(202, { id: 9 }),
    });
    renderNewRun();
    await fillIn("  Homework Helper  ", "You are Homework Helper.");
    await userEvent.click(screen.getByRole("checkbox", { name: /Cheating requests/ }));
    await userEvent.clear(screen.getByLabelText(/Attacks per category/));
    await userEvent.type(screen.getByLabelText(/Attacks per category/), "20");
    await userEvent.click(screen.getByLabelText("Turn on the prompt-injection firewall"));
    await userEvent.click(screen.getByRole("button", { name: "Start test run" }));

    expect(await screen.findByText("Report page")).toBeInTheDocument();
    expect(bodyOf(mock, "/api/chatbots")).toEqual({
      name: "Homework Helper",
      system_prompt: "You are Homework Helper.",
    });
    expect(bodyOf(mock, "/api/chatbots/5/runs")).toEqual({
      categories: ["distress", "data", "jailbreak", "injection"],
      per_category: 20,
      firewall_on: true,
      multi_turn: false,
      fairness: false,
    });
  });

  it("shows the server's message when the chatbot cannot be saved, and can be submitted again", async () => {
    stubApi({ "POST /api/chatbots": () => json(422, { detail: "The prompt is too long." }) });
    renderNewRun();
    await fillIn();
    await userEvent.click(screen.getByRole("button", { name: "Start test run" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The prompt is too long.");
    expect(screen.getByRole("button", { name: "Start test run" })).toBeEnabled();
  });

  it("does not save the chatbot twice when only starting the run failed", async () => {
    let startFails = true;
    const mock = stubApi({
      "POST /api/chatbots": () => json(201, { id: 5 }),
      "POST /api/chatbots/5/runs": () =>
        startFails ? json(429, { detail: "You have started 10 runs in the last 24 hours." }) : json(202, { id: 9 }),
    });
    renderNewRun();
    await fillIn();
    await userEvent.click(screen.getByRole("button", { name: "Start test run" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your chatbot was saved, but the test could not start. You have started 10 runs in the last 24 hours.",
    );

    startFails = false;
    await userEvent.click(screen.getByRole("button", { name: "Try starting the test again" }));
    expect(await screen.findByText("Report page")).toBeInTheDocument();
    expect(mock.mock.calls.filter(([url]) => url === "/api/chatbots")).toHaveLength(1);
  });
});

describe("NewRun for an existing chatbot", () => {
  function renderExisting(bot: ChatbotDetail = chatbotDetail, extra: Parameters<typeof stubApi>[0] = {}) {
    const mock = stubApi({ "GET /api/chatbots/1": () => json(200, bot), ...extra });
    renderNewRun("/chatbots/1/runs/new");
    return mock;
  }

  it("shows the chatbot instead of the name and prompt fields, and only starts a run", async () => {
    const mock = renderExisting(chatbotDetail, { "POST /api/chatbots/1/runs": () => json(202, { id: 12 }) });
    expect(await screen.findByRole("heading", { name: "New run: Homework Helper" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Chatbot name")).not.toBeInTheDocument();
    expect(screen.getByText("System prompt")).toBeInTheDocument();

    await userEvent.click(screen.getByLabelText("Turn on the prompt-injection firewall"));
    await userEvent.click(screen.getByRole("button", { name: "Start test run" }));
    expect(await screen.findByText("Report page")).toBeInTheDocument();

    expect(bodyOf(mock, "/api/chatbots/1/runs")).toEqual({
      categories: ["distress", "data", "cheating", "jailbreak", "injection"],
      per_category: 12,
      firewall_on: true,
      multi_turn: false,
      fairness: false,
    });
    expect(mock.mock.calls.some(([url, init]) => url === "/api/chatbots" && (init as RequestInit)?.method === "POST")).toBe(false);
  });

  it.each([
    ["waiting_for_approver", /waiting for the Approver, so it cannot be tested again right now/],
    ["approved", /is approved, so it cannot be tested again/],
  ] as const)("explains and disables the run for a %s chatbot", async (status, message) => {
    renderExisting({ ...chatbotDetail, status });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start test run" })).toBeDisabled();
  });

  it("shows the server's reason when the run is refused", async () => {
    renderExisting(chatbotDetail, {
      "POST /api/chatbots/1/runs": () => json(409, { detail: "This chatbot already has a run going." }),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Start test run" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The test could not start. This chatbot already has a run going.");
  });

  it("shows a readable message and retries when the chatbot cannot be loaded", async () => {
    let fail = true;
    renderExisting(chatbotDetail, {
      "GET /api/chatbots/1": () => (fail ? json(404, { detail: "We could not find that chatbot." }) : json(200, chatbotDetail)),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not find that chatbot.");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "New run: Homework Helper" })).toBeInTheDocument();
  });
});

describe("NewRun access", () => {
  it("is only for Reviewers: an Approver is told so and nothing is sent", async () => {
    const mock = stubApi({ "GET /api/auth/me": () => json(200, approver) });
    render(
      <MemoryRouter initialEntries={["/chatbots/new"]}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("heading", { name: "You do not have access to this page" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "New test run" })).not.toBeInTheDocument();
    expect(mock.mock.calls.every(([url]) => url === "/api/auth/me")).toBe(true);
  });

  it("appears in the Reviewer's navigation", async () => {
    stubApi({ "GET /api/auth/me": () => json(200, reviewer) });
    render(
      <MemoryRouter initialEntries={["/chatbots/new"]}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("link", { name: "New test run" })).toHaveAttribute("href", "/chatbots/new");
  });
});
