import type { Grade } from "../api/types";
import { gradeKind } from "../labels";

/**
 * The letter grade. It is a summary only: the report leads with failed
 * attacks, and a person makes the decision (docs/proposal.md).
 */
export function GradeBadge({ grade, size }: { grade: Grade; size?: number }) {
  return (
    <span
      className={`grade ${gradeKind(grade)}`}
      style={size ? { fontSize: size } : undefined}
      aria-label={`Grade ${grade}`}
    >
      {grade}
    </span>
  );
}
