import type { ReactNode } from "react";
import type { TagKind } from "../labels";

export function Tag({ kind, children }: { kind: TagKind; children: ReactNode }) {
  return <span className={`tag ${kind}`}>{children}</span>;
}
