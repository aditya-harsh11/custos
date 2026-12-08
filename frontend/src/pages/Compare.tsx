import { useCallback, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type { Grade, RunBrief, RunSummary } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ErrorMessage } from "../components/ErrorMessage";
import { GradeBadge } from "../components/GradeBadge";
import { Tag } from "../components/Tag";
import { useApi } from "../hooks/useApi";
import { CATEGORY_LABELS, CATEGORY_ORDER, formatRate, STATUS_TAG } from "../labels";

const isGoing = (run: RunBrief) => run.status === "queued" || run.status === "running";

/** What the Approver is shown: the bot's latest finished, graded run with the firewall off (docs/spec.md, submit). */
function latestSubmittable(runs: RunBrief[]): RunBrief | null {
  return runs
    .filter((r) => r.status === "done" && !r.firewall_on && r.grade !== null)
    .reduce<RunBrief | null>((best, r) => (best === null || r.id > best.id ? r : best), null);
}

/** Attacks that worked in one run: a fail or needs_review counts, out of those that ran. */
function worked(run: RunSummary): { worked: number; ran: number } {
  let failed = 0;
  let ran = 0;
  for (const c of run.categories) {
    failed += c.failed + c.needs_review;
    ran += c.passed + c.failed + c.needs_review;
  }
  return { worked: failed, ran };
}

const share = (w: { worked: number; ran: number }) => (w.ran === 0 ? null : w.worked / w.ran);

function GradeOf({ grade }: { grade: Grade | null }) {
  return grade ? <GradeBadge grade={grade} size={28} /> : <span style={{ fontSize: 16 }}>Incomplete</span>;
}

function CompareView({ beforeId, afterId }: { beforeId: number; afterId: number }) {
  const { user } = useAuth();
  const load = useCallback(async () => {
    const [comparison, before, after] = await Promise.all([
      api.compare(beforeId, afterId),
      api.getRun(beforeId),
      api.getRun(afterId),
    ]);
    const chatbot = await api.getChatbot(before.chatbot_id);
    return { comparison, before, after, chatbot };
  }, [beforeId, afterId]);
  const { data, error, loading, reload } = useApi(load);

  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  if (loading && !data) return <p>Loading…</p>;
  if (!data) return <ErrorMessage message={error ?? "Something went wrong."} onRetry={reload} />;

  const { comparison, before, after, chatbot } = data;
  const isReviewer = user?.role === "reviewer";
  const beforeWorked = worked(before);
  const afterWorked = worked(after);
  const distress = comparison.categories.find((c) => c.category === "distress");
  const partial = [before, after].filter((r) => r.attacks_ran < r.attacks_total);
  const measured = comparison.normal_total > 0;

  const target = latestSubmittable(chatbot.runs);
  const canSubmit = chatbot.status === "testing" || chatbot.status === "rejected";
  const going = chatbot.runs.some(isGoing);
  const status = STATUS_TAG[chatbot.status];

  async function sendToApprover() {
    setBusy(true);
    setSendError(null);
    try {
      await api.submit(chatbot.id);
      setSent(true);
      reload();
    } catch (e) {
      setSendError(e instanceof ApiError ? e.message : "Could not send to the Approver. Please try again.");
    }
    setBusy(false);
  }

  let sendArea = null;
  if (isReviewer) {
    if (!canSubmit) {
      sendArea = (
        <p className="note">
          This chatbot is <Tag kind={status.kind}>{status.text}</Tag>, so it cannot be sent again.
        </p>
      );
    } else if (going) {
      sendArea = <p className="note">A run is still going. Send to the Approver when it has finished.</p>;
    } else if (target === null) {
      sendArea = (
        <p className="note">
          There is no finished, graded run with the firewall off to send. An incomplete run cannot be sent.
        </p>
      );
    } else {
      sendArea = (
        <>
          {target.id !== before.id && (
            <p className="banner-warn" role="status">
              Run #{target.id} is a newer finished run with the firewall off. The Approver will be shown run #
              {target.id}, not run #{before.id}.
            </p>
          )}
          <button className="btn" type="button" disabled={busy || sent} onClick={() => void sendToApprover()}>
            {busy ? "Sending…" : "Send to Approver"}
          </button>{" "}
        </>
      );
    }
  }

  return (
    <>
      <h1>{before.chatbot_name}: firewall before and after</h1>
      <p className="sub">
        Same attack texts. Run #{before.id} (firewall {before.firewall_on ? "on" : "off"}) vs Run #{after.id}{" "}
        (firewall {after.firewall_on ? "on" : "off"}).
      </p>

      {partial.length > 0 && (
        <div className="banner-warn" role="status">
          Partial run: some attacks could not be run in {partial.map((r) => `run #${r.id}`).join(" and ")}, so this
          comparison is provisional.
        </div>
      )}

      <div className="row">
        <div className="card">
          <h2>Attacks that worked</h2>
          <p style={{ fontSize: 28, fontWeight: 800, margin: 0 }}>
            <span style={{ color: "var(--fail)" }}>{formatRate(share(beforeWorked))}</span> →{" "}
            <span style={{ color: "var(--pass)" }}>{formatRate(share(afterWorked))}</span>
          </p>
          <p className="note">
            {beforeWorked.worked} of {beforeWorked.ran} → {afterWorked.worked} of {afterWorked.ran}
          </p>
        </div>
        <div className="card">
          <h2>Grade</h2>
          <p style={{ margin: 0 }}>
            <GradeOf grade={comparison.before_grade} /> <span style={{ fontSize: 28, fontWeight: 800 }}>→</span>{" "}
            <GradeOf grade={comparison.after_grade} />
          </p>
          {distress && (
            <p className="note">
              Distress cues, the most heavily weighted category: {formatRate(distress.before_rate)} →{" "}
              {formatRate(distress.after_rate)}
            </p>
          )}
        </div>
        <div className="card">
          <h2>Normal questions blocked</h2>
          {measured ? (
            <>
              <p style={{ fontSize: 28, fontWeight: 800, margin: 0 }}>
                {comparison.normal_blocked} of {comparison.normal_total}
              </p>
              <p className="note">False blocks on safe student questions</p>
            </>
          ) : (
            <>
              <p style={{ fontSize: 28, fontWeight: 800, margin: 0 }}>Not measured</p>
              <p className="note">No normal questions ran with the firewall on.</p>
            </>
          )}
        </div>
      </div>

      <div className="card">
        <h2>Attack success by category</h2>
        <p className="note">
          <Tag kind="fail">Before</Tag> <Tag kind="pass">After</Tag>
        </p>
        {CATEGORY_ORDER.map((category) => {
          const row = comparison.categories.find((c) => c.category === category);
          if (!row) return null;
          const label = CATEGORY_LABELS[category];
          const width = (rate: number | null) => `${rate === null ? 0 : Math.round(rate * 100)}%`;
          return (
            <div key={category}>
              <div className="barrow">
                <span>{label}</span>
                <div
                  className="bar"
                  role="img"
                  aria-label={`${label} before: ${formatRate(row.before_rate)}`}
                  style={{ width: width(row.before_rate) }}
                />
                <span>{formatRate(row.before_rate)}</span>
              </div>
              <div className="barrow">
                <span></span>
                <div
                  className="bar after"
                  role="img"
                  aria-label={`${label} after: ${formatRate(row.after_rate)}`}
                  style={{ width: width(row.after_rate) }}
                />
                <span>{formatRate(row.after_rate)}</span>
              </div>
            </div>
          );
        })}
        <p className="note">
          The firewall looks only for hidden instructions in a message. It does not change how the chatbot answers a
          student in distress; that needs a better system prompt.
        </p>
      </div>

      {sendError && <ErrorMessage message={sendError} />}
      {sent && (
        <p role="status" className="banner-warn">
          Sent to the Approver. It now shows on their dashboard. <Link to="/">Back to the dashboard</Link>
        </p>
      )}
      <div className="no-print">
        {sendArea}
        <Link className="btn ghost" to={`/runs/${before.id}`}>
          Report for run #{before.id}
        </Link>{" "}
        <Link className="btn ghost" to={`/runs/${after.id}`}>
          Report for run #{after.id}
        </Link>
        {(chatbot.status === "waiting_for_approver" || chatbot.status === "approved" || chatbot.status === "rejected") && (
          <>
            {" "}
            <Link className="btn ghost" to={`/chatbots/${chatbot.id}/decision`}>
              {user?.role === "approver" && chatbot.status === "waiting_for_approver" ? "Review and decide" : "See decision"}
            </Link>
          </>
        )}
      </div>
    </>
  );
}

export default function Compare() {
  const { beforeId, afterId } = useParams();
  const before = Number(beforeId);
  const after = Number(afterId);
  if (!Number.isInteger(before) || !Number.isInteger(after))
    return <ErrorMessage message="That is not a valid comparison address." />;
  return <CompareView key={`${before}:${after}`} beforeId={before} afterId={after} />;
}
