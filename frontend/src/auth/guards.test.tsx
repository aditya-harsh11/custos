import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approver, json, reviewer, stubApi } from "../test-utils";
import { AuthProvider } from "./AuthContext";
import { RequireRole } from "./guards";

afterEach(() => vi.unstubAllGlobals());

function renderGuarded(user: typeof reviewer) {
  stubApi({ "GET /api/auth/me": () => json(200, user) });
  return render(
    <MemoryRouter>
      <AuthProvider>
        <RequireRole role="reviewer">
          <p>Reviewer-only content</p>
        </RequireRole>
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe("RequireRole", () => {
  it("shows the page to the right role", async () => {
    renderGuarded(reviewer);
    expect(await screen.findByText("Reviewer-only content")).toBeInTheDocument();
  });

  it("explains instead of showing the page to the wrong role", async () => {
    renderGuarded(approver);
    expect(
      await screen.findByRole("heading", { name: "You do not have access to this page" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Your role is Approver/)).toBeInTheDocument();
    expect(screen.queryByText("Reviewer-only content")).not.toBeInTheDocument();
  });
});
