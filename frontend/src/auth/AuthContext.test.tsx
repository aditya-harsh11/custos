import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { request } from "../api/client";
import { json, reviewer, stubApi } from "../test-utils";
import { AuthProvider, useAuth } from "./AuthContext";

function Probe() {
  const auth = useAuth();
  return (
    <div>
      <p data-testid="status">{auth.status}</p>
      <p data-testid="user">{auth.user?.name ?? "nobody"}</p>
      <p data-testid="error">{auth.error ?? ""}</p>
      <button onClick={() => void auth.signIn("jordan.lee@lakeview.example", "pw")}>sign in</button>
      <button onClick={() => void auth.signOut()}>sign out</button>
      <button onClick={auth.retry}>retry</button>
    </div>
  );
}

function renderProbe() {
  return render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("AuthProvider", () => {
  it("starts loading, then knows who is signed in", async () => {
    stubApi({ "GET /api/auth/me": () => json(200, reviewer) });
    renderProbe();
    expect(screen.getByTestId("status")).toHaveTextContent("loading");
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("signedIn"));
    expect(screen.getByTestId("user")).toHaveTextContent("Jordan Lee");
  });

  it("is signed out when the server says there is no session", async () => {
    stubApi({ "GET /api/auth/me": () => json(401, { detail: "Not signed in." }) });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("signedOut"));
    expect(screen.getByTestId("user")).toHaveTextContent("nobody");
  });

  it("reports an unreachable server as an error, not as signed out, and can retry", async () => {
    const fetchMock = stubApi({ "GET /api/auth/me": () => json(200, reviewer) });
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderProbe();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("error"));
    expect(screen.getByTestId("error")).toHaveTextContent(/cannot reach the custos server/i);

    await userEvent.click(screen.getByRole("button", { name: "retry" }));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("signedIn"));
  });

  it("signs in and signs out", async () => {
    stubApi({
      "GET /api/auth/me": () => json(401, { detail: "Not signed in." }),
      "POST /api/auth/login": () => json(200, reviewer),
      "POST /api/auth/logout": () => json(204),
    });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("signedOut"));

    await userEvent.click(screen.getByRole("button", { name: "sign in" }));
    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("Jordan Lee"));

    await userEvent.click(screen.getByRole("button", { name: "sign out" }));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("signedOut"));
  });

  it("goes back to signed out when a later request finds the session has ended", async () => {
    stubApi({
      "GET /api/auth/me": () => json(200, reviewer),
      "GET /api/chatbots": () => json(401, { detail: "Not signed in." }),
    });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("signedIn"));

    await act(async () => {
      await request("GET", "/chatbots").catch(() => undefined);
    });
    expect(screen.getByTestId("status")).toHaveTextContent("signedOut");
  });
});
