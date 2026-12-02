// A task's line as the Tasks widget and the Tasks tab show it (T-TASK-d): ID, title, labels, the assignee's mark and,
// for a blocked task, the reason. Task text is untrusted: text nodes only, invisible and direction characters made
// visible.
import type { TaskAssignee, TaskEntry } from "../../ipc/types";
import { visible } from "../git/visible";

/** Who a task is assigned to, in words (the mark's accessible name). */
export const ASSIGNEE_TEXT: Record<Exclude<TaskAssignee, "none">, string> = {
  claude: "Assigned to Claude Code",
  user: "Assigned to you",
};

/** The assignee's mark: "C" for Claude Code, "U" for the user, nothing for none. */
export function AssigneeMark({ assignee }: { assignee: TaskAssignee }) {
  if (assignee === "none") return null;
  const text = ASSIGNEE_TEXT[assignee];
  return (
    <span
      className={`tasks__assignee tasks__assignee--${assignee}`}
      role="img"
      aria-label={text}
      title={text}
    >
      {assignee === "claude" ? "C" : "U"}
    </span>
  );
}

/** The row's content: the first line (ID, title, assignee), then labels and the blocked reason when there are any. */
export function TaskRowContent({
  entry,
  compact = false,
}: {
  entry: TaskEntry;
  compact?: boolean;
}) {
  const reason = entry.status === "blocked" ? entry.blockedReason : null;
  return (
    <>
      <span className="tasks__line">
        <span className="tasks__id">{visible(entry.id)}</span>
        <span className="tasks__title">{visible(entry.title) || entry.id}</span>
        <AssigneeMark assignee={entry.assignee} />
      </span>
      {!compact && entry.labels.length > 0 && (
        <span className="tasks__labels">
          {entry.labels.map((l, i) => (
            <span key={`${i}:${l}`} className="tasks__label">
              {visible(l)}
            </span>
          ))}
        </span>
      )}
      {reason && <span className="tasks__reason">Blocked: {visible(reason)}</span>}
    </>
  );
}
