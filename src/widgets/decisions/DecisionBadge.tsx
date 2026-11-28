// The pending-decisions badge (T-M7-02, D-160, D-161): the count of a project's decisions waiting for an answer, on
// the Workspace tab label and on the project tab; hidden at 0 (AC-M7-02). Blocking decisions make it amber with a "!"
// (not by colour alone); its words ("2 decisions waiting for you, 1 blocking") are its accessible name and tooltip.
import { useStore } from "zustand";
import { summaryOf, type DecisionsState, type DecisionsStore } from "../../state/decisions";

export interface PendingCounts {
  pending: number;
  blocking: number;
}

/** The project's pending and blocking counts; 0 while nothing is known or the folder is unavailable. */
export const pendingOf = (s: DecisionsState, projectId: string): PendingCounts => {
  const summary = summaryOf(s, projectId);
  if (!summary || summary.unavailable) return { pending: 0, blocking: 0 };
  return { pending: summary.counts.pending, blocking: summary.counts.blocking };
};

/** "1 decision waiting for you", "3 decisions waiting for you, 1 blocking". */
export function pendingText({ pending, blocking }: PendingCounts): string {
  const base = `${pending} ${pending === 1 ? "decision" : "decisions"} waiting for you`;
  return blocking > 0 ? `${base}, ${blocking} blocking` : base;
}

export function DecisionBadge({
  decisions,
  projectId,
  id,
  className,
}: {
  decisions: DecisionsStore;
  projectId: string;
  /** For `aria-describedby` where the badge sits beside a control (the project tab). */
  id?: string;
  className?: string;
}) {
  // Two primitive selections: a selector must not return a new object each time.
  const pending = useStore(decisions, (s) => pendingOf(s, projectId).pending);
  const blocking = useStore(decisions, (s) => pendingOf(s, projectId).blocking);
  if (pending === 0) return null;
  const text = pendingText({ pending, blocking });
  return (
    <span
      id={id}
      className={`decision-badge${blocking > 0 ? " decision-badge--blocking" : ""}${className ? ` ${className}` : ""}`}
      role="img"
      aria-label={text}
      title={text}
      data-testid="decision-badge"
    >
      {pending}
      {blocking > 0 && <span aria-hidden="true">!</span>}
    </span>
  );
}
