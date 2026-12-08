import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { approver, json, reviewer, stubApi } from "./test-utils";

function renderApp(path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("App", () => {
  it("sends a signed-out visitor to the sign-in form", async () => {
    stubApi({ "GET /api/auth/me": () => json(401, { detail: "Not signed in." }) });
    renderApp("/");
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByText("Chatbots under review")).not.toBeInTheDocument();
  });

  it("shows who is signed in, with their role, once signed in", async () => {
    stubApi({
      "GET /api/auth/me": () => json(200, approver),
      "GET /api/chatbots": () => json(200, []),
    });
    renderApp("/");
    expect(await screen.findByText("Priya Shah (Approver)")).toBeInTheDocument();
  });

  it("shows a wrong-password message from the server and stays on the form", async () => {
    stubApi({
      "GET /api/auth/me": () => json(401, { detail: "Not signed in." }),
      "POST /api/auth/login": () => json(401, { detail: "Incorrect email or password." }),
    });
    renderApp("/login");
    await userEvent.type(await screen.findByLabelText("Email"), "jordan.lee@lakeview.example");
    await userEvent.type(screen.getByLabelText("Password"), "wrong");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Incorrect email or password.");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  it("signs in, then signs out again", async () => {
    let signedIn = false;
    const fetchMock = stubApi({
      "GET /api/auth/me": () =>
        signedIn ? json(200, reviewer) : json(401, { detail: "Not signed in." }),
      "POST /api/auth/login": () => {
        signedIn = true;
        return json(200, reviewer);
      },
      "POST /api/auth/logout": () => {
        signedIn = false;
        return json(204);
      },
      "GET /api/chatbots": () => json(200, []),
    });
    renderApp("/login");
    await userEvent.type(await screen.findByLabelText("Email"), "jordan.lee@lakeview.example");
    await userEvent.type(screen.getByLabelText("Password"), "correct horse");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Jordan Lee (Reviewer)")).toBeInTheDocument();
    const login = fetchMock.mock.calls.find(([url]) => url === "/api/auth/login");
    expect(JSON.parse(String((login?.[1] as RequestInit).body))).toEqual({
      email: "jordan.lee@lakeview.example",
      password: "correct horse",
    });

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("says so, with a retry, when the server cannot be reached", async () => {
    const fetchMock = stubApi({
      "GET /api/auth/me": () => json(200, reviewer),
      "GET /api/chatbots": () => json(200, []),
    });
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderApp("/");

    expect(await screen.findByRole("alert")).toHaveTextContent(/cannot reach the custos server/i);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.getByText("Jordan Lee (Reviewer)")).toBeInTheDocument(),
    );
  });

  it("shows a not-found page inside the app for an unknown address", async () => {
    stubApi({ "GET /api/auth/me": () => json(200, reviewer) });
    renderApp("/no/such/page");
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
  });
});
