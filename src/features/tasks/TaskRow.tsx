// Task text is untrusted: text nodes only, invisible and direction characters made visible.
import type { TaskEntry } from "../../ipc/types";
import { useAgent } from "../../state/agents";
import { visible } from "../../text/visible";

/** The files' word `claude` means the project's agent, whichever it is. */
export function AssigneeMark({
  projectId,
  entry: { assignee, agent },
}: {
  projectId: string;
  entry: Pick<TaskEntry, "assignee" | "agent">;
}) {
  const { name } = useAgent(projectId);
  if (assignee === "none") return null;
  const parallel = agent === null ? "" : `, agent ${visible(agent)}`;
  const text = `Assigned to ${assignee === "claude" ? name : "you"}${parallel}`;
  return (
    <span
      className={`tasks__assignee tasks__assignee--${assignee}`}
      role="img"
      aria-label={text}
      title={text}
    >
      {assignee === "claude" ? name[0] : "Y"}
    </span>
  );
}

/** The number alone, as a task is called by it; "TASK-000" is the same on every row. The whole ID is read out, as one word. */
export function TaskId({ id }: { id: string }) {
  const number = visible(id).replace(/^TASK-0*/, "");
  return (
    <span className="tasks__id" title={visible(id)}>
      <span className="visually-hidden">{visible(id)}</span>
      <span aria-hidden="true">{number}</span>
    </span>
  );
}

/** The labels are in the opened task and on the board, why it is blocked in the opened task only. */
export function TaskRowContent({ projectId, entry }: { projectId: string; entry: TaskEntry }) {
  return (
    <>
      <span className="tasks__line">
        <TaskId id={entry.id} />
        <span className="tasks__title">{visible(entry.title) || entry.id}</span>
        <AssigneeMark projectId={projectId} entry={entry} />
      </span>
    </>
  );
}
