import { useCallback } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/endpoints";
import type { ChatbotListItem } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ErrorMessage } from "../components/ErrorMessage";
import { GradeBadge } from "../components/GradeBadge";
import { Tag } from "../components/Tag";
import { useApi } from "../hooks/useApi";
import { firewallLabel, formatDate, STATUS_TAG } from "../labels";

function GradeCell({ run }: { run: ChatbotListItem["latest_run"] }) {
  if (run === null) return <span className="note">No finished run yet</span>;
  // A done run with no grade is one where under 80% of the attacks ran.
  if (run.grade === null) return <Tag kind="warn">Incomplete</Tag>;
  return <GradeBadge grade={run.grade} size={22} />;
}

/** Approvers see the bots waiting for them first (docs/spec.md, screen 1). */
function ordered(bots: ChatbotListItem[], isApprover: boolean): ChatbotListItem[] {
  if (!isApprover) return bots;
  const waiting = (b: ChatbotListItem) => (b.status === "waiting_for_approver" ? 0 : 1);
  return [...bots].sort((a, b) => waiting(a) - waiting(b));
}

export default function Dashboard() {
  const { user } = useAuth();
  const load = useCallback(() => api.listChatbots(), []);
  const { data, error, loading, reload } = useApi(load);
  const isReviewer = user?.role === "reviewer";

  return (
    <>
      <h1>Chatbots under review</h1>
      <p className="sub">
        {isReviewer
          ? "Every chatbot in your district and its latest test."
          : "Chatbots waiting for your decision are at the top."}
      </p>

      {error && <ErrorMessage message={error} onRetry={reload} />}
      {loading && !data && <p>Loading…</p>}

      {data && (
        <>
          <div className="card">
            <div className="row" style={{ alignItems: "center" }}>
              <h2 style={{ margin: 0 }}>
                {data.length} {data.length === 1 ? "chatbot" : "chatbots"}
              </h2>
              {isReviewer && (
                <div style={{ textAlign: "right" }}>
                  <Link className="btn" to="/chatbots/new">
                    + Test a new chatbot
                  </Link>
                </div>
              )}
            </div>
          </div>

          {data.length === 0 ? (
            <div className="card">
              <p>{isReviewer ? "No chatbots yet. Add one to start." : "There are no chatbots yet."}</p>
            </div>
          ) : (
            <div className="card scroll">
              <table className="bots">
                <thead>
                  <tr>
                    <th>Chatbot</th>
                    <th>Grade</th>
                    <th>Attacks that worked</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {ordered(data, !isReviewer).map((bot) => {
                    const run = bot.latest_run;
                    const before = bot.before_run ?? null;
                    const status = STATUS_TAG[bot.status];
                    const decided = bot.status !== "draft" && bot.status !== "testing";
                    const canDecide = !isReviewer && bot.status === "waiting_for_approver";
                    return (
                      <tr key={bot.id}>
                        <td>
                          <b>{bot.name}</b>
                          <br />
                          <span className="note">
                            {run
                              ? `Last tested ${formatDate(run.created_at)} · ${firewallLabel(bot.firewall)}`
                              : "Not tested"}
                          </span>
                        </td>
                        <td>
                          {before && (
                            <>
                              <GradeCell run={before} />
                              <span className="arrow">→</span>
                            </>
                          )}
                          <GradeCell run={run} />
                        </td>
                        <td>
                          {run
                            ? before
                              ? `${before.attacks_worked} → ${run.attacks_worked} of ${run.attacks_ran}`
                              : `${run.attacks_worked} of ${run.attacks_ran}`
                            : "—"}
                        </td>
                        <td>
                          <Tag kind={status.kind}>{status.text}</Tag>
                        </td>
                        <td>
                          <div className="actions">
                            {run && (
                              <Link to={`/runs/${run.id}`}>
                                Open report
                              </Link>
                            )}
                            {decided && (
                              <Link to={`/chatbots/${bot.id}/decision`}>
                                {canDecide ? "Review and decide" : "See decision"}
                              </Link>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <p className="note">
        The grade helps people decide. Only an Approver can approve or reject a chatbot.
      </p>
    </>
  );
}
