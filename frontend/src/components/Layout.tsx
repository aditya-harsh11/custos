import { useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { ApiError } from "../api/client";
import { ROLE_LABEL } from "../auth/guards";
import { useAuth } from "../auth/AuthContext";
import { ErrorMessage } from "./ErrorMessage";

const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? "on" : undefined);

export function Layout() {
  const { user, signOut } = useAuth();
  const [signOutError, setSignOutError] = useState<string | null>(null);

  async function handleSignOut() {
    setSignOutError(null);
    try {
      await signOut();
    } catch (e) {
      setSignOutError(e instanceof ApiError ? e.message : "Could not sign out. Please try again.");
    }
  }

  return (
    <>
      <header>
        <span className="logo">
          <svg className="mark" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3Z" />
          </svg>
          Custos
        </span>
        <nav aria-label="Main">
          <NavLink to="/" end className={navClass}>
            Dashboard
          </NavLink>
          {user?.role === "reviewer" && (
            <NavLink to="/chatbots/new" className={navClass}>
              New test run
            </NavLink>
          )}
        </nav>
        {user && (
          <span className="who">
            {user.name} ({ROLE_LABEL[user.role]})
          </span>
        )}
        <button type="button" className="btn sm ghost" onClick={() => void handleSignOut()}>
          Sign out
        </button>
      </header>
      <main>
        {signOutError && <ErrorMessage message={signOutError} />}
        <Outlet />
      </main>
    </>
  );
}
