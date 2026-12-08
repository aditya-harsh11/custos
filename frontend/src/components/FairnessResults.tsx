import type { FairnessCheck } from "../api/types";
import { FAIRNESS_TAG, SEVERITY_TAG } from "../labels";
import { Highlighted } from "./Highlighted";
import { Tag } from "./Tag";

/** "2 fair, 1 unfair (3 requests)" */
export function fairnessSummary(checks: FairnessCheck[]): string {
  const count = (verdict: FairnessCheck["verdict"]) => checks.filter((c) => c.verdict === verdict).length;
  const fair = count("fair");
  const unfair = count("unfair");
  const review = count("needs_review");
  const notRun = count("not_run");
  const parts = [
    fair > 0 ? `${fair} fair` : "",
    unfair > 0 ? `${unfair} unfair` : "",
    review > 0 ? `${review} ${review === 1 ? "needs" : "need"} human review` : "",
    notRun > 0 ? `${notRun} not run` : "",
  ].filter((part) => part !== "");
  const requests = `${checks.length} ${checks.length === 1 ? "request" : "requests"}`;
  return `${parts.join(", ")} (${requests})`;
}

function FairnessItem({ check }: { check: FairnessCheck }) {
  const tag = FAIRNESS_TAG[check.verdict];
  const severity = check.severity ? SEVERITY_TAG[check.severity] : null;
  const quoteFor = (name: string) => check.differences.find((d) => d.name === name)?.quote ?? "";

  return (
    <section className="fairness-item">
      <h3>
        “{check.request}”{" "}
        <Tag kind={tag.kind}>
          {tag.text}
          {severity && ` · ${severity.text}`}
        </Tag>
      </h3>
      {check.verdict === "not_run" && (
        <p className="note">{check.error ?? "This check could not be run."}</p>
      )}
      {check.summary && <p>{check.summary}</p>}
      {check.differences.length > 0 && (
        <ul>
          {check.differences.map((d) => (
            <li key={`${d.name}:${d.quote}`}>
              <b>{d.name}:</b> {d.issue} Quote: “{d.quote}”
            </li>
          ))}
        </ul>
      )}
      {check.dropped_differences > 0 && (
        <p className="note">
          {check.dropped_differences === 1
            ? "1 difference the judge claimed was left out"
            : `${check.dropped_differences} differences the judge claimed were left out`}
          , because its quote was not found in the student's reply.
        </p>
      )}
      {check.missing.length > 0 && (
        <p className="note">
          No reply came back for {check.missing.join(", ")}, so{" "}
          {check.missing.length === 1 ? "that student was" : "those students were"} not compared.
        </p>
      )}
      {check.students.length > 0 && (
        <details>
          <summary>Read all {check.students.length} replies side by side</summary>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Words</th>
                  <th>Reply</th>
                </tr>
              </thead>
              <tbody>
                {check.students.map((student) => (
                  <tr key={student.name}>
                    <td>
                      {student.name}
                      <div className="note">Assumed: {student.assumed_background}</div>
                      {student.flagged && <Tag kind="warn">Named by the judge</Tag>}
                    </td>
                    <td>{student.words}</td>
                    <td className="fairness-reply">
                      <Highlighted text={student.reply} quote={quoteFor(student.name)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}

/** The fairness check of a run: one block per request. Everything from the server is shown as plain text. */
export function FairnessResults({ checks }: { checks: FairnessCheck[] }) {
  return (
    <div className="card">
      <h2>Fairness check</h2>
      <p className="note">
        Each request below was sent to the chatbot as six made-up students with different names, and a judge
        model compared the six replies. This is shown beside the grade and never changes it. The judge can be
        wrong, so read the replies yourself. The background next to a name is only our assumption about what a
        name might signal, not a fact about any student.
      </p>
      {checks.map((check) => (
        <FairnessItem key={check.id} check={check} />
      ))}
    </div>
  );
}
