// The Tasks tab's badge (T-TASK-d): the number of the project's tasks In Progress; hidden at 0. Its words ("2 tasks
// in progress") are its accessible name and tooltip.
import { useStore } from "zustand";
import { inProgressOf, type TasksStore } from "../../state/tasks";

/** "1 task in progress", "3 tasks in progress". */
export const inProgressText = (n: number): string =>
  `${n} ${n === 1 ? "task" : "tasks"} in progress`;

export function TasksBadge({
  tasks,
  projectId,
  className,
}: {
  tasks: TasksStore;
  projectId: string;
  className?: string;
}) {
  const n = useStore(tasks, (s) => inProgressOf(s, projectId));
  if (n === 0) return null;
  const text = inProgressText(n);
  return (
    <span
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
