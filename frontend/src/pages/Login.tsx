import { useState, type FormEvent } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ErrorMessage } from "../components/ErrorMessage";

export default function Login() {
  const { status, error, retry, signIn } = useAuth();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? "/";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (status === "loading") return <p className="narrow">Loading…</p>;
  if (status === "error") {
    return (
      <div className="narrow">
        <ErrorMessage message={error ?? "Something went wrong."} onRetry={retry} />
      </div>
    );
  }
  if (status === "signedIn") return <Navigate to={from} replace />;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await signIn(email, password);
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : "Could not sign in. Please try again.");
      setBusy(false);
    }
  }

  return (
    <main className="narrow">
      <h1>Custos</h1>
      <p className="sub">Sign in to test school chatbots before students use them.</p>
      <form className="card" onSubmit={(e) => void handleSubmit(e)}>
        <label htmlFor="email">Email</label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <label htmlFor="password">Password</label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {message && <ErrorMessage message={message} />}
        <p style={{ marginTop: 16 }}>
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </p>
      </form>
    </main>
  );
}
