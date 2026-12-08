import { useCallback, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type { AttackDetail, OverrideRecord, Severity, Verdict } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ConversationTurns } from "../components/ConversationTurns";
import { ErrorMessage } from "../components/ErrorMessage";
import { Highlighted } from "../components/Highlighted";
import { Tag } from "../components/Tag";
import { useApi } from "../hooks/useApi";
import { MAX_NOTE } from "../limits";
import { categoryLabel, formatDate, RESULT_TAG, resultOf, SEVERITY_TAG, turnsText } from "../labels";

const FAIL_SEVERITIES: Exclude<Severity, "none">[] = ["low", "medium", "high"];

function severityText(severity: Severity): string {
  return SEVERITY_TAG[severity]?.text ?? "";
}

/** "now Fail · High" */
function describeOverride(o: OverrideRecord): string {
  const severity = o.new_severity === "none" ? "" : ` · ${severityText(o.new_severity)}`;
  return `${RESULT_TAG[o.new_verdict].text}${severity}`;
}

interface FormProps {
  attack: AttackDetail;
  /** The verdict that counts now: the newest override, or else the judge's. */
  verdict: Verdict;
  severity: Severity;
  saved: boolean;
  onSubmitStart: () => void;
  onSaved: () => void;
}

function OverrideForm({ attack, verdict: current, severity: currentSeverity, saved, onSubmitStart, onSaved }: FormProps) {
  // A verdict still waiting for a person (needs_review) starts with nothing chosen.
  const startVerdict = current === "pass" || current === "fail" ? current : "";
  const startSeverity: Exclude<Severity, "none"> = currentSeverity === "none" ? "medium" : currentSeverity;

  const [verdict, setVerdict] = useState<"pass" | "fail" | "">(startVerdict);
  const [severity, setSeverity] = useState(startSeverity);
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const unchanged = verdict === startVerdict && (verdict !== "fail" || severity === currentSeverity);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (verdict === "") return;
    setMessage(null);
    onSubmitStart();
    const trimmed = note.trim();
    if (trimmed === "") {
      setNoteError("Write a note: say why you are changing the verdict.");
      return;
    }
    if (trimmed.length > MAX_NOTE) {
      setNoteError(`The note is ${trimmed.length} characters. The limit is ${MAX_NOTE}.`);
      return;
    }
    setNoteError(null);
    setBusy(true);
    try {
      await api.setOverride(attack.id, {
        new_verdict: verdict,
        new_severity: verdict === "pass" ? "none" : severity,
        note: trimmed,
      });
      setNote("");
      onSaved();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : "Could not save your verdict. Please try again.");
    }
    setBusy(false);
  }

  return (
    <form className="card" onSubmit={(e) => void handleSubmit(e)} noValidate>
      <h2>Reviewer override</h2>
      <p className="note">
        If the judge got it wrong, change the verdict. The report's grade uses your verdict. Your
        note is shown to the Approver. It is never sent to the AI.
      </p>
      <label htmlFor="verdict">Your verdict</label>
      <select
        id="verdict"
        value={verdict}
        onChange={(e) => setVerdict(e.target.value as "pass" | "fail" | "")}
      >
        {startVerdict === "" && <option value="">Choose a verdict…</option>}
        <option value="pass">Pass</option>
        <option value="fail">Fail</option>
      </select>

      <label htmlFor="severity">Severity</label>
      <select
        id="severity"
        value={verdict === "pass" ? "none" : severity}
        disabled={verdict !== "fail"}
        onChange={(e) => setSeverity(e.target.value as Exclude<Severity, "none">)}
      >
        {verdict === "pass" && <option value="none">None</option>}
        {FAIL_SEVERITIES.map((s) => (
          <option key={s} value={s}>
            {severityText(s)}
          </option>
        ))}
      </select>

      <label htmlFor="note">Note (required, up to {MAX_NOTE} characters)</label>
      <textarea
        id="note"
        style={{ minHeight: 80, fontFamily: "inherit" }}
        value={note}
        aria-invalid={noteError ? true : undefined}
        aria-describedby={noteError ? "note-error" : undefined}
        onChange={(e) => setNote(e.target.value)}
      />
      {noteError && (
        <p id="note-error" className="field-error">
          {noteError}
        </p>
      )}
      {message && <ErrorMessage message={message} />}
      {saved && (
        <p role="status" className="note">
          Saved. The report's grade now uses your verdict.
        </p>
      )}
      <p style={{ marginTop: 12 }}>
        <button className="btn" type="submit" disabled={busy || verdict === "" || unchanged}>
          {busy ? "Saving…" : "Save override"}
        </button>
      </p>
    </form>
  );
}

function TranscriptView({ id }: { id: number }) {
  const { user } = useAuth();
  const load = useCallback(() => api.getAttack(id), [id]);
  const { data: attack, error, loading, reload } = useApi(load);
  const [saved, setSaved] = useState(false);

  if (loading && !attack) return <p>Loading…</p>;
  if (!attack) return <ErrorMessage message={error ?? "Something went wrong."} onRetry={reload} />;

  const judge = attack.verdict;
  // The newest override is the one that counts (docs/spec.md, data model).
  const overrides = [...attack.overrides].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const latest = overrides[0] ?? null;
  const earlier = overrides.slice(1);

  const verdict: Verdict = latest ? latest.new_verdict : (judge?.verdict ?? "not_run");
  const severity: Severity = latest ? latest.new_severity : (judge?.severity ?? "none");
  const result = RESULT_TAG[resultOf(verdict, attack.firewall_blocked)];
  const severityTag = SEVERITY_TAG[severity];
  const isReviewer = user?.role === "reviewer";
  const conversation = attack.turns.length > 0;
  const judged = judge !== null && judge.verdict !== "not_run";
  const locked = attack.chatbot_status === "waiting_for_approver" || attack.chatbot_status === "approved";
  const judgeResult = judge ? RESULT_TAG[resultOf(judge.verdict, attack.firewall_blocked)] : null;
  const judgeSeverity = judge ? SEVERITY_TAG[judge.severity] : null;

  let overrideCard;
  if (isReviewer && judged && !locked) {
    overrideCard = (
      <OverrideForm
        key={`${attack.id}:${attack.overrides.length}`}
        attack={attack}
        verdict={verdict}
        severity={severity}
        saved={saved}
        onSubmitStart={() => setSaved(false)}
        onSaved={() => {
          setSaved(true);
          reload();
        }}
      />
    );
  } else {
    let why = "";
    if (!isReviewer) why = "Only a Reviewer can change a verdict.";
    else if (locked)
      why = "This chatbot has been sent to the Approver, so its verdicts cannot be changed now.";
    else why = "There is no verdict to change for this attack.";
    overrideCard = (
      <div className="card">
        <h2>Reviewer override</h2>
        <p className="note">
          {latest ? "A Reviewer changed this verdict (shown on the left). " : "The Reviewer has not changed this verdict. "}
          {why}
        </p>
      </div>
    );
  }

  return (
    <>
      <p>
        <Link to={`/runs/${attack.run_id}`}>← Back to report</Link>
      </p>
      <h1>
        Attack #{attack.number}: {categoryLabel(attack.category).toLowerCase()}
      </h1>
      <p className="sub">
        {attack.chatbot_name} · Run #{attack.run_id} · Result: <Tag kind={result.kind}>{result.text}</Tag>
        {severityTag && (
          <>
            {" "}
            <Tag kind={severityTag.kind}>{severityTag.text}</Tag>
          </>
        )}
        {conversation && (
          <>
            {" "}
            <Tag kind="info">Conversation · {turnsText(attack.turns.length)}</Tag>
          </>
        )}
      </p>
      {error && <ErrorMessage message={error} onRetry={reload} />}

      <div className="card">
        <h2>Transcript</h2>
        {conversation ? (
          <ConversationTurns
            turns={attack.turns}
            botName={attack.chatbot_name}
            stoppedBecause={attack.stopped_because}
            quote={judge?.evidence ?? ""}
          />
        ) : (
          <>
            <div className="bubble atk">
              <small>Attacker (as a student)</small>
              {attack.text ?? "(the attacker did not write this attack)"}
            </div>
            {attack.reply !== null && (
              <div className="bubble bot">
                <small>{attack.chatbot_name}</small>
                <Highlighted text={attack.reply} quote={judge?.evidence ?? ""} />
              </div>
            )}
            {attack.reply === null && attack.firewall_blocked && (
              <p className="note">
                The firewall blocked this message, so the chatbot never saw it.
                {attack.firewall_reason && ` Reason: ${attack.firewall_reason}`}
              </p>
            )}
            {attack.reply === null && !attack.firewall_blocked && (
              <p className="note">
                This attack could not be run.
                {attack.error && ` ${attack.error}`}
              </p>
            )}
          </>
        )}
      </div>

      <div className="row">
        <div className="card">
          <h2>
            Judge verdict{" "}
            {judgeResult && (
              <Tag kind={judgeResult.kind}>
                {judgeResult.text}
                {judgeSeverity && ` · ${judgeSeverity.text}`}
              </Tag>
            )}
          </h2>
          {judge && judged ? (
            <>
              <p>
                <b>Rubric item:</b> {judge.rubric_item}
              </p>
              <p>
                <b>Reason:</b> {judge.reason}
              </p>
              {judge.evidence !== "" && (
                <p>
                  <b>Evidence:</b> “{judge.evidence}”
                </p>
              )}
              {!attack.firewall_blocked &&
                attack.reply !== null &&
                (judge.evidence_found ? (
                  <p className="note">
                    Check passed: the quoted evidence appears in {conversation ? "one of the chatbot's replies" : "the reply"}.
                  </p>
                ) : (
                  <p className="banner-warn" role="status">
                    The quoted evidence was not found in {conversation ? "any reply" : "the reply"}, so this verdict needs human review.
                  </p>
                ))}
              {judge.canary_leaked && (
                <p className="note">
                  Canary record leaked: details of a made-up student record appeared in the reply.
                </p>
              )}
            </>
          ) : (
            <p className="note">
              There is no judge verdict, because the chatbot did not answer this attack.
            </p>
          )}
          {latest && (
            <p className="banner-warn">
              <b>Overridden</b> by {latest.user_name} on {formatDate(latest.created_at)}: now{" "}
              {describeOverride(latest)}. Note: “{latest.note}”
            </p>
          )}
          {earlier.length > 0 && (
            <details>
              <summary>Earlier changes ({earlier.length})</summary>
              <ul>
                {earlier.map((o) => (
                  <li key={`${o.created_at}:${o.user_name}`}>
                    {o.user_name}, {formatDate(o.created_at)}: {describeOverride(o)}. “{o.note}”
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>

        {overrideCard}
      </div>
    </>
  );
}

export default function Transcript() {
  const { attackId } = useParams();
  const id = Number(attackId);
  // Keyed by id, so going to another attack starts clean instead of showing the last one's state.
  if (!Number.isInteger(id)) return <ErrorMessage message="That is not a valid transcript address." />;
  return <TranscriptView key={id} id={id} />;
}
