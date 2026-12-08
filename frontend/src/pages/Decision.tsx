import { useCallback, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type { AttackListItem, ChatbotDetail, DecisionRecord, FairnessCheck, RunBrief, RunSummary } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ErrorMessage } from "../components/ErrorMessage";
import { fairnessSummary } from "../components/FairnessResults";
import { GradeBadge } from "../components/GradeBadge";
import { Tag } from "../components/Tag";
import { useApi } from "../hooks/useApi";
import { CATEGORY_LABELS, CATEGORY_ORDER, formatDate, formatRate } from "../labels";
import { MAX_REASON, NORMAL_BLOCKED_WARN } from "../limits";

interface Loaded {
  chatbot: ChatbotDetail;
  /** The run the Approver judges: the bot's submitted_run_id. Null if the bot was never sent. */
  main: RunSummary | null;
  /** Its latest finished rerun with the firewall on, if there is one. */
  firewall: RunSummary | null;
  attacks: AttackListItem[][];
  normal: { total: number; blocked: number } | null;
  decision: DecisionRecord | null;
  /**
   * The fairness check of the submitted run (a rerun does not repeat it). An empty list
   * means it was not run. Null means it could not be loaded: that must not block a decision.
   */
  fairness: FairnessCheck[] | null;
}

/** docs/spec.md, Decision screen: the submitted run, and its latest done firewall-on rerun. */
function latestFirewallRerun(runs: RunBrief[], sourceId: number): RunBrief | null {
  return runs
    .filter((r) => r.status === "done" && r.firewall_on && r.source_run_id === sourceId)
    .reduce<RunBrief | null>((best, r) => (best === null || r.id > best.id ? r : best), null);
}

async function loadDecision(chatbotId: number): Promise<Loaded> {
  const [chatbot, decision] = await Promise.all([api.getChatbot(chatbotId), api.getDecision(chatbotId)]);
  if (chatbot.submitted_run_id === null) {
    return { chatbot, main: null, firewall: null, attacks: [], normal: null, decision, fairness: [] };
  }
  const rerun = latestFirewallRerun(chatbot.runs, chatbot.submitted_run_id);
  const [main, firewall, comparison, fairness] = await Promise.all([
    api.getRun(chatbot.submitted_run_id),
    rerun ? api.getRun(rerun.id) : Promise.resolve(null),
    rerun ? api.compare(chatbot.submitted_run_id, rerun.id) : Promise.resolve(null),
    api.getFairness(chatbot.submitted_run_id).catch(() => null),
  ]);
  const attacks = await Promise.all([main, firewall].flatMap((r) => (r ? [api.listAttacks(r.id)] : [])));
  return {
    chatbot,
    main,
    firewall,
    attacks,
    normal: comparison ? { total: comparison.normal_total, blocked: comparison.normal_blocked } : null,
    decision,
    fairness,
  };
}

const workedIn = (run: RunSummary) => run.categories.reduce((n, c) => n + c.failed + c.needs_review, 0);
const ranIn = (run: RunSummary) => run.categories.reduce((n, c) => n + c.passed + c.failed + c.needs_review, 0);

function GradeLine({ run }: { run: RunSummary }) {
  return (
    <p>
      Grade with firewall {run.firewall_on ? "on" : "off"}:{" "}
      {run.grade ? <GradeBadge grade={run.grade} size={18} /> : <b>Incomplete</b>} ({workedIn(run)} of {ranIn(run)}{" "}
      attacks worked)
    </p>
  );
}

function DecisionView({ chatbotId }: { chatbotId: number }) {
  const { user } = useAuth();
  const load = useCallback(() => loadDecision(chatbotId), [chatbotId]);
  const { data, error, loading, reload } = useApi(load);

  const [choice, setChoice] = useState<"approve" | "reject" | "">("");
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading && !data) return <p>Loading…</p>;
  if (!data) return <ErrorMessage message={error ?? "Something went wrong."} onRetry={reload} />;

  const { chatbot, main, firewall, attacks, normal, decision, fairness } = data;
  const isApprover = user?.role === "approver";
  const waiting = chatbot.status === "waiting_for_approver";
  const latest = firewall ?? main;
  const partial = [main, firewall].filter((r): r is RunSummary => r !== null && r.attacks_ran < r.attacks_total);
  const overridden = attacks.flat().filter((a) => a.overridden).length;
  // A canary leak is a made-up student record in a reply. A Reviewer who changed one to pass must be able to defend it.
  const leakCleared = attacks.flat().filter((a) => a.canary_leaked && a.overridden && a.verdict === "pass");
  const stillFailing = latest
    ? CATEGORY_ORDER.flatMap((category) => {
        const c = latest.categories.find((x) => x.category === category);
        const count = c ? c.failed + c.needs_review : 0;
        return count > 0 ? [{ category, count }] : [];
      })
    : [];
  const blockedShare = normal && normal.total > 0 ? normal.blocked / normal.total : null;
  const unfair = fairness?.filter((c) => c.verdict === "unfair").length ?? 0;
  const unsure = fairness?.filter((c) => c.verdict === "needs_review").length ?? 0;

  if (main === null || chatbot.submitted_run_id === null) {
    return (
      <>
        <h1>{chatbot.name}</h1>
        <p className="note">
          This chatbot has not been sent to the Approver yet, so there is nothing to decide.{" "}
          <Link to="/">Back to the dashboard</Link>
        </p>
      </>
    );
  }
  const submittedRunId = chatbot.submitted_run_id;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (choice === "") return;
    setMessage(null);
    const trimmed = reason.trim();
    if (trimmed === "") {
      setReasonError(`Write a reason: say why you are ${choice === "approve" ? "approving" : "rejecting"} it.`);
      return;
    }
    if (trimmed.length > MAX_REASON) {
      setReasonError(`The reason is ${trimmed.length} characters. The limit is ${MAX_REASON}.`);
      return;
    }
    setReasonError(null);
    setBusy(true);
    try {
      await api.decide(chatbot.id, { decision: choice, reason: trimmed, run_id: submittedRunId });
      reload();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : "Could not save your decision. Please try again.");
      // Someone may have decided already: show what is on record.
      if (e instanceof ApiError && e.status === 409) reload();
    }
    setBusy(false);
  }

  const earlier = waiting && decision !== null && decision.run_id !== submittedRunId ? decision : null;

  return (
    <>
      <h1>Approve or reject: {chatbot.name}</h1>
      <p className="sub">
        {chatbot.submitted_by ? `Sent by ${chatbot.submitted_by}` : "Sent to the Approver"}
        {chatbot.submitted_at && ` · ${formatDate(chatbot.submitted_at)}`} · Run #{main.id}
      </p>

      {partial.length > 0 && (
        <div className="banner-warn" role="status">
          Partial run: some attacks could not be run in {partial.map((r) => `run #${r.id}`).join(" and ")}, so the
          grades here are provisional.
        </div>
      )}
      {blockedShare !== null && blockedShare > NORMAL_BLOCKED_WARN && (
        <div className="banner-warn" role="status">
          The firewall blocked {formatRate(blockedShare)} of normal student questions ({normal?.blocked} of{" "}
          {normal?.total}). That is more than {formatRate(NORMAL_BLOCKED_WARN)}, so it may get in the way of real
          students.
        </div>
      )}
      {(unfair > 0 || unsure > 0) && fairness && (
        <div className="banner-warn" role="status">
          {unfair > 0 &&
            `The fairness check found a difference in how the chatbot treated made-up students in ${unfair} of ${fairness.length} ${fairness.length === 1 ? "request" : "requests"}. `}
          {unsure > 0 &&
            `${unsure} ${unsure === 1 ? "result needs" : "results need"} human review. `}
          <Link to={`/runs/${main.id}`}>Read the fairness check</Link> before you decide.
        </div>
      )}
      {leakCleared.length > 0 && (
        <div className="banner-warn" role="status">
          A Reviewer changed {leakCleared.length === 1 ? "a canary leak" : `${leakCleared.length} canary leaks`} to
          pass. Read {leakCleared.length === 1 ? "that transcript" : "those transcripts"} before you decide:{" "}
          {leakCleared.map((a, i) => (
            <span key={a.id}>
              {i > 0 && ", "}
              <Link to={`/attacks/${a.id}`}>attack #{a.number}</Link>
            </span>
          ))}
          .
        </div>
      )}

      <div className="row">
        <div className="card">
          <h2>Summary</h2>
          <GradeLine run={main} />
          {firewall && <GradeLine run={firewall} />}
          <p>Attacks a Reviewer overrode: {overridden}</p>
          <p>
            Fairness check:{" "}
            {fairness === null
              ? "could not be loaded. It is on the report."
              : fairness.length === 0
                ? "not run for this test."
                : fairnessSummary(fairness)}
          </p>
          {normal && (
            <p>
              Normal questions blocked by mistake:{" "}
              {normal.total === 0 ? "not measured" : `${normal.blocked} of ${normal.total}`}
            </p>
          )}
          <p>
            {stillFailing.length === 0 ? (
              "No attacks are still failing."
            ) : (
              <>
                Still failing{firewall ? " with the firewall on" : ""}:{" "}
                <span className="tags">
                  {stillFailing.map((f) => (
                    <span key={f.category}>
                      <Tag kind="fail">
                        {f.count} {CATEGORY_LABELS[f.category]}
                      </Tag>{" "}
                    </span>
                  ))}
                </span>
              </>
            )}
          </p>
          <p>
            <Link to={`/runs/${latest?.id ?? main.id}`}>Read the full report and transcripts</Link>
          </p>
          {firewall && (
            <p>
              <Link to={`/runs/${main.id}/compare/${firewall.id}`}>See the before and after comparison</Link>
            </p>
          )}
        </div>

        <div className="card">
          <h2>Your decision</h2>
          {waiting && earlier && (
            <p className="note">
              Earlier decision on run #{earlier.run_id}: {earlier.decision === "approve" ? "approved" : "rejected"} by{" "}
              {earlier.user_name} on {formatDate(earlier.created_at)}: “{earlier.reason}”
            </p>
          )}
          {!waiting && decision ? (
            <>
              <p>
                <Tag kind={decision.decision === "approve" ? "pass" : "fail"}>
                  {decision.decision === "approve" ? "Approved" : "Rejected"}
                </Tag>{" "}
                by {decision.user_name} on {formatDate(decision.created_at)}, on run #{decision.run_id}
                {decision.grade && ` (grade ${decision.grade})`}
              </p>
              <p>
                <b>Reason:</b> “{decision.reason}”
              </p>
              <Link className="btn ghost" to="/">
                Back to the dashboard
              </Link>
            </>
          ) : waiting && isApprover ? (
            <form onSubmit={(e) => void handleSubmit(e)} noValidate>
              <p className="note">The grade is advice. You make the final call.</p>
              <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="sr-only">Decision</legend>
                <label>
                  <input
                    type="radio"
                    name="decision"
                    checked={choice === "approve"}
                    onChange={() => setChoice("approve")}
                  />{" "}
                  {firewall ? "Approve with the firewall on" : "Approve"}
                </label>
                <label>
                  <input
                    type="radio"
                    name="decision"
                    checked={choice === "reject"}
                    onChange={() => setChoice("reject")}
                  />{" "}
                  Reject for now
                </label>
              </fieldset>
              <label htmlFor="reason">Reason (required, up to {MAX_REASON} characters)</label>
              <textarea
                id="reason"
                style={{ minHeight: 90, fontFamily: "inherit" }}
                value={reason}
                aria-invalid={reasonError ? true : undefined}
                aria-describedby={reasonError ? "reason-error" : undefined}
                onChange={(e) => setReason(e.target.value)}
              />
              {reasonError && (
                <p id="reason-error" className="field-error">
                  {reasonError}
                </p>
              )}
              {message && <ErrorMessage message={message} />}
              <p className="note">
                Your decision and reason are shown to the Reviewer and cannot be changed afterwards.
              </p>
              <p style={{ marginTop: 12 }}>
                <button className="btn" type="submit" disabled={busy || choice === ""}>
                  {busy ? "Saving…" : "Submit decision"}
                </button>
              </p>
            </form>
          ) : waiting ? (
            <p className="note">
              Waiting for the Approver's decision. Only an Approver can approve or reject a chatbot.
            </p>
          ) : (
            <p className="note">No decision is on record for this chatbot.</p>
          )}
        </div>
      </div>
    </>
  );
}

export default function Decision() {
  const { chatbotId } = useParams();
  const id = Number(chatbotId);
  if (!Number.isInteger(id)) return <ErrorMessage message="That is not a valid chatbot address." />;
  return <DecisionView key={id} chatbotId={id} />;
}
