// Hidden at 0. Blocking decisions make it amber with a "!": not by colour alone.
import { useStore } from "zustand";
import { summaryOf, type DecisionsState, type DecisionsStore } from "../../state/decisions";

interface PendingCounts {
  pending: number;
  blocking: number;
}

/** 0 while nothing is known or the folder is unavailable. */
export const pendingOf = (s: DecisionsState, projectId: string): PendingCounts => {
  const summary = summaryOf(s, projectId);
  if (!summary || summary.unavailable) return { pending: 0, blocking: 0 };
  return { pending: summary.counts.pending, blocking: summary.counts.blocking };
};

/** "1 open decision", "3 open decisions, 1 blocking". */
function pendingText({ pending, blocking }: PendingCounts): string {
  const base = `${pending} open ${pending === 1 ? "decision" : "decisions"}`;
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
