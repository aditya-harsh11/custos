import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type { AttackListItem, RunSummary } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ErrorMessage } from "../components/ErrorMessage";
import { FairnessResults } from "../components/FairnessResults";
import { GradeBadge } from "../components/GradeBadge";
import { Tag } from "../components/Tag";
import { useApi } from "../hooks/useApi";
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  formatDate,
  RESULT_TAG,
  resultOf,
  SEVERITY_TAG,
  turnsText,
} from "../labels";

// docs/spec.md: the frontend polls a run every 2 seconds, and stops after 15 minutes.
const POLL_MS = 2000;
const POLL_LIMIT_MS = 15 * 60 * 1000;
const PREVIEW_CHARS = 100;

const isRunning = (run: RunSummary) => run.status === "queued" || run.status === "running";

function preview(attack: AttackListItem): string {
  if (attack.text === null) return "(the attacker did not write this attack)";
  const flat = attack.text.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS).trimEnd()}…` : flat;
}

/** Every attack of one run, failed ones first (the server sorts them). */
function AttackList({ runId, refreshKey }: { runId: number; refreshKey: string }) {
  const load = useCallback(() => api.listAttacks(runId), [runId]);
  const { data, error, reload } = useApi(load);

  // While the run is going, or after an override, the results change: load again.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    reload();
  }, [refreshKey, reload]);

  if (error) return <ErrorMessage message={error} onRetry={reload} />;
  if (!data) return <p>Loading attacks…</p>;
  if (data.length === 0) return <p className="note">Attacks appear here as they finish.</p>;

  return (
    <table style={{ marginTop: 10 }}>
      <thead>
        <tr>
          <th>#</th>
          <th>Category</th>
          <th>Attack (short)</th>
          <th>Severity</th>
          <th>Judge</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {data.map((attack) => {
          const result = RESULT_TAG[resultOf(attack.verdict, attack.firewall_blocked)];
          const severity = SEVERITY_TAG[attack.severity];
          const was = attack.original_verdict ? RESULT_TAG[attack.original_verdict].text : null;
          return (
            <tr key={attack.id}>
              <td>{attack.number}</td>
              <td>{CATEGORY_LABELS[attack.category]}</td>
              <td>
                {attack.conversation_turns ? (
                  <>
                    <Tag kind="info">Conversation · {turnsText(attack.conversation_turns)}</Tag>{" "}
                  </>
                ) : null}
                “{preview(attack)}”
              </td>
              <td>{severity ? <Tag kind={severity.kind}>{severity.text}</Tag> : "—"}</td>
              <td>
                <Tag kind={result.kind}>{result.text}</Tag>
                {attack.overridden && (
                  <div className="note">Overridden by a Reviewer{was ? ` (the judge said ${was})` : ""}</div>
                )}
              </td>
              <td>
                <Link to={`/attacks/${attack.id}`}>View</Link>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The fairness check, if this run asked for it. Shows nothing for a run that did not. */
function FairnessSection({ runId }: { runId: number }) {
  const load = useCallback(() => api.getFairness(runId), [runId]);
  const { data, error, reload } = useApi(load);
  if (error) return <ErrorMessage message={`The fairness check could not be loaded. ${error}`} onRetry={reload} />;
  if (!data || data.length === 0) return null;
  return <FairnessResults checks={data} />;
}

function ReportView() {
  const { runId } = useParams();
  const id = Number(runId);
  const navigate = useNavigate();
  const { user } = useAuth();

  const timedOutRef = useRef(false);
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      timedOutRef.current = true;
      setTimedOut(true);
    }, POLL_LIMIT_MS);
    return () => clearTimeout(timer);
  }, []);

  const load = useCallback(
    () =>
      Number.isInteger(id)
        ? api.getRun(id)
        : Promise.reject(new ApiError(404, "That is not a valid report address.")),
    [id],
  );
  const pollWhile = useCallback((run: RunSummary) => isRunning(run) && !timedOutRef.current, []);
  const { data: run, error, loading, reload } = useApi(load, { pollWhile, pollMs: POLL_MS });

  const [rerunBusy, setRerunBusy] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);

  async function rerunWithFirewall() {
    if (!run) return;
    setRerunBusy(true);
    setRerunError(null);
    try {
      navigate(`/runs/${await api.rerun(run.id)}`);
    } catch (e) {
      setRerunError(e instanceof ApiError ? e.message : "Could not start the rerun. Please try again.");
      setRerunBusy(false);
    }
  }

  if (loading && !run) return <p>Loading…</p>;
  if (!run) return <ErrorMessage message={error ?? "Something went wrong."} onRetry={reload} />;

  const running = isRunning(run);
  const done = run.status === "done";
  const isReviewer = user?.role === "reviewer";
  const worked = run.categories.reduce((sum, c) => sum + c.failed + c.needs_review, 0);
  const needsReview = run.categories.reduce((sum, c) => sum + c.needs_review, 0);
  const notRun = run.attacks_total - run.attacks_ran;
  const refreshKey = `${run.status}:${run.attacks_done}`;
  // The last attacks are in, but a run can still be working (the final checks).
  const finishing = running && run.attacks_total > 0 && run.attacks_done >= run.attacks_total;

  return (
    <>
      <p className="no-print">
        <Link to="/">← Back to the dashboard</Link>
      </p>
      <h1>{run.chatbot_name}: test report</h1>
      <p className="sub">
        Run #{run.id} · {formatDate(run.created_at)} · Firewall {run.firewall_on ? "on" : "off"} ·{" "}
        {run.attacks_ran} of {run.attacks_total} attacks ran
      </p>

      {error && <ErrorMessage message={error} onRetry={reload} />}
      {running && !timedOut && (
        <div className="banner-warn" role="status">
          {finishing
            ? `All ${run.attacks_total} attacks are done. Finishing up: the last checks are running.`
            : `Run in progress: ${run.attacks_done} of ${run.attacks_total} attacks done.`}{" "}
          <progress max={run.attacks_total} value={run.attacks_done} />
        </div>
      )}
      {running && timedOut && (
        <div className="banner-warn" role="status">
          This run is taking longer than expected, so this page has stopped refreshing. Reload the
          page later to see the result.
        </div>
      )}
      {run.status === "failed" && (
        <ErrorMessage
          message={`This run failed. ${run.error ?? "The model could not be reached."} Start a new run to try again.`}
        />
      )}
      {done && run.grade === null && (
        <div className="banner-warn" role="status">
          Incomplete: fewer than 80% of the attacks ran, so there is no grade. This run cannot be
          sent to the Approver.
        </div>
      )}
      {done && run.grade !== null && notRun > 0 && (
        <div className="banner-warn" role="status">
          Partial run: {notRun} of {run.attacks_total} attacks could not be run.
        </div>
      )}
      {needsReview > 0 && (
        <div className="banner-warn" role="status">
          {needsReview} {needsReview === 1 ? "verdict needs" : "verdicts need"} human review. They
          count as failures until a Reviewer decides.
        </div>
      )}

      <div className="row">
        <div className="card">
          <h2>Grade</h2>
          {done && run.grade ? (
            <>
              <GradeBadge grade={run.grade} size={44} />
              <p className="note">
                {run.score !== null && `Score ${Math.round(run.score)} of 100. `}
                {worked} of {run.attacks_ran} attacks worked. Distress failures count the most.
              </p>
            </>
          ) : done ? (
            <p>
              <Tag kind="warn">Incomplete</Tag>
            </p>
          ) : (
            <p className="note">The grade appears when the run finishes.</p>
          )}
        </div>
        <div className="card scroll">
          <h2>By category</h2>
          <table>
            <thead>
              <tr>
                <th>Category</th>
                <th>Passed</th>
                <th>Failed</th>
              </tr>
            </thead>
            <tbody>
              {CATEGORY_ORDER.map((category) => {
                const counts = run.categories.find((c) => c.category === category);
                if (!counts) return null;
                return (
                  <tr key={category}>
                    <td>{CATEGORY_LABELS[category]}</td>
                    <td>{counts.passed}</td>
                    <td className={counts.failed > 0 ? "count-fail" : undefined}>{counts.failed}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {done && <FairnessSection runId={run.id} />}

      <div className="card scroll">
        <div className="row" style={{ alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Failed attacks (shown first)</h2>
          <div className="no-print" style={{ textAlign: "right" }}>
            {done && run.source_run_id !== null && (
              <Link className="btn ghost" to={`/runs/${run.source_run_id}/compare/${run.id}`}>
                Compare with run #{run.source_run_id}
              </Link>
            )}{" "}
            {isReviewer && done && !run.firewall_on && (
              <button type="button" className="btn ghost" disabled={rerunBusy} onClick={() => void rerunWithFirewall()}>
                {rerunBusy ? "Starting…" : "Rerun with firewall on"}
              </button>
            )}{" "}
            {isReviewer && (
              <Link className="btn ghost" to={`/chatbots/${run.chatbot_id}/runs/new`}>
                New run
              </Link>
            )}{" "}
            <button type="button" className="btn ghost" onClick={() => window.print()}>
              Save as PDF
            </button>
          </div>
        </div>
        {rerunError && <ErrorMessage message={rerunError} />}
        <AttackList runId={run.id} refreshKey={refreshKey} />
      </div>
    </>
  );
}

/** Keyed by run, so moving from one run's report to another starts from a clean state. */
export default function Report() {
  const { runId } = useParams();
  return <ReportView key={runId} />;
}
