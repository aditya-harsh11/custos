import type { ReactNode } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import type { Role } from "../api/types";
import { ErrorMessage } from "../components/ErrorMessage";
import { useAuth } from "./AuthContext";

export const ROLE_LABEL: Record<Role, string> = {
  reviewer: "Reviewer",
  approver: "Approver",
};

/** Send people who are not signed in to the sign-in page, and bring them back after. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status, error, retry } = useAuth();
  const location = useLocation();

  if (status === "loading") return <p className="narrow">Loading…</p>;
  if (status === "error") {
    return (
      <div className="narrow">
        <ErrorMessage message={error ?? "Something went wrong."} onRetry={retry} />
      </div>
    );
  }
  if (status === "signedOut") {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  return <>{children}</>;
}

/**
 * Show a page only to one role. This only saves people from a dead end: the
 * backend refuses the request for the wrong role anyway (docs/spec.md,
 * "Roles and access control"). Never rely on this check for security.
 */
export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const { user } = useAuth();
  if (user?.role !== role) {
    return (
      <div className="card">
        <h1>You do not have access to this page</h1>
        <p className="sub">
          This page is for the {ROLE_LABEL[role]} role
          {user ? `. Your role is ${ROLE_LABEL[user.role]}` : ""}.
        </p>
        <Link className="btn" to="/">
          Back to the dashboard
        </Link>
      </div>
    );
  }
  return <>{children}</>;
}
