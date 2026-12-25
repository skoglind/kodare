// Tasks In Review, which wait for the user; hidden at 0.
import { useStore } from "zustand";
import { inReviewOf, type TasksStore } from "./store";

/** "1 task to review", "3 tasks to review". */
const toReviewText = (n: number): string => `${n} ${n === 1 ? "task" : "tasks"} to review`;

export function TasksBadge({
  tasks,
  projectId,
  id,
  className,
}: {
  tasks: TasksStore;
  projectId: string;
  /** For `aria-describedby` where the badge sits beside a control (the project tab). */
  id?: string;
  className?: string;
}) {
  const n = useStore(tasks, (s) => inReviewOf(s, projectId));
  if (n === 0) return null;
  const text = toReviewText(n);
  return (
    <span
      id={id}
      className={`tasks-badge${className ? ` ${className}` : ""}`}
      role="img"
      aria-label={text}
      title={text}
      data-testid="tasks-badge"
    >
      {n}
    </span>
  );
}
