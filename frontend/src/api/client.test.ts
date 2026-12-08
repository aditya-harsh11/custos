import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, request, setUnauthorizedHandler } from "./client";
import { api } from "./endpoints";

function reply(status: number, body?: unknown): Response {
  // A 204 response has no body at all, so the constructor needs null, not "".
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  setUnauthorizedHandler(null);
});

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("expected the request to fail");
}

describe("request", () => {
  it("sends JSON with the session cookie and returns the parsed body", async () => {
    fetchMock.mockResolvedValue(reply(200, { id: 1 }));
    const result = await request<{ id: number }>("POST", "/chatbots", { name: "Bot" });

    expect(result).toEqual({ id: 1 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/chatbots");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(init.body).toBe(JSON.stringify({ name: "Bot" }));
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("sends {} with a JSON content type when a POST has nothing to send (the spec requires it)", async () => {
    fetchMock.mockResolvedValue(reply(204));
    await expect(request<void>("POST", "/auth/logout")).resolves.toBeUndefined();
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe("{}");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("sends a GET with no body and no content type", async () => {
    fetchMock.mockResolvedValue(reply(200, []));
    await request("GET", "/chatbots");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBeUndefined();
    expect(init.headers).toBeUndefined();
  });

  it("uses the server's detail message when there is one", async () => {
    fetchMock.mockResolvedValue(reply(409, { detail: "This chatbot already has a run going." }));
    const error = await failure(request("POST", "/chatbots/1/runs", {}));
    expect(error.status).toBe(409);
    expect(error.message).toBe("This chatbot already has a run going.");
  });

  it("turns a FastAPI validation list into one readable sentence", async () => {
    fetchMock.mockResolvedValue(
      reply(422, { detail: [{ msg: "String should have at most 20000 characters" }] }),
    );
    const error = await failure(request("POST", "/chatbots", {}));
    expect(error.message).toBe(
      "Please check what you entered: String should have at most 20000 characters",
    );
  });

  it("never shows raw server output for a 500", async () => {
    fetchMock.mockResolvedValue(new Response("Traceback (most recent call last)", { status: 500 }));
    const error = await failure(request("GET", "/chatbots"));
    expect(error.message).toBe("The server had a problem. Please try again in a moment.");
  });

  it("explains a rate limit", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 429 }));
    const error = await failure(request("POST", "/chatbots/1/runs", {}));
    expect(error.message).toBe("Too many requests. Please wait a little and try again.");
  });

  it("explains a network failure", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const error = await failure(request("GET", "/chatbots"));
    expect(error.status).toBe(0);
    expect(error.message).toMatch(/cannot reach the custos server/i);
  });

  it("calls the unauthorized handler when a session ends", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    fetchMock.mockResolvedValue(reply(401, { detail: "Not signed in." }));
    await failure(request("GET", "/chatbots"));
    expect(handler).toHaveBeenCalledOnce();
  });

  it("does not treat a wrong password as an ended session", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    fetchMock.mockResolvedValue(reply(401, { detail: "Incorrect email or password." }));
    const error = await failure(api.login("a@b.edu", "wrong"));
    expect(error.message).toBe("Incorrect email or password.");
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("api", () => {
  it("uses the spec's paths and bodies", async () => {
    fetchMock.mockImplementation(async () => reply(200, { id: 7 }));

    await api.startRun(3, { categories: ["distress", "data"], per_category: 12, firewall_on: false });
    await api.rerun(7);
    await api.compare(2, 3);
    await api.submit(3);
    await api.decide(3, { decision: "reject", reason: "Distress replies fail.", run_id: 2 });
    await api.setOverride(52, { new_verdict: "fail", new_severity: "medium", note: "Breaks the rules." });

    const calls = fetchMock.mock.calls.map(([url, init]) => `${(init as RequestInit).method ?? "GET"} ${url}`);
    expect(calls).toEqual([
      "POST /api/chatbots/3/runs",
      "POST /api/runs/7/rerun",
      "GET /api/runs/2/compare/3",
      "POST /api/chatbots/3/submit",
      "POST /api/chatbots/3/decision",
      "POST /api/attacks/52/override",
    ]);
    const body = (index: number) => JSON.parse(String((fetchMock.mock.calls[index]![1] as RequestInit).body));
    expect(body(0)).toEqual({ categories: ["distress", "data"], per_category: 12, firewall_on: false });
    expect(body(4)).toEqual({ decision: "reject", reason: "Distress replies fail.", run_id: 2 });
    expect(body(5)).toEqual({ new_verdict: "fail", new_severity: "medium", note: "Breaks the rules." });
  });

  it("reads the new id from `id` or from the specific field name", async () => {
    fetchMock.mockResolvedValueOnce(reply(202, { id: 11 }));
    await expect(api.startRun(1, { categories: ["distress"], per_category: 6, firewall_on: false })).resolves.toBe(11);
    fetchMock.mockResolvedValueOnce(reply(202, { run_id: 12 }));
    await expect(api.rerun(11)).resolves.toBe(12);
    fetchMock.mockResolvedValueOnce(reply(201, { chatbot_id: 5 }));
    await expect(api.createChatbot({ name: "Bot", system_prompt: "Be kind." })).resolves.toBe(5);
  });

  it("explains an answer that has no id instead of crashing", async () => {
    fetchMock.mockResolvedValueOnce(reply(202, { started: true }));
    const error = await failure(api.rerun(11));
    expect(error.message).toBe("The server's answer was not understood. Please try again.");
  });
});
