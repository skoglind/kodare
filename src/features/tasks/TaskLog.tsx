// Its log, newest first, and the comment box that adds to it.
import { useId, useRef } from "react";
import type { TaskDetail, TaskLogEntry } from "../../ipc/types";
import { useAgent } from "../../state/agents";
import { commandKey } from "../../state/platform";
import { isFlag } from "../../state/keptView";
import { keyText } from "../../state/shortcuts";
import { Button } from "../../ui/common/Button";
import { LinkedText, type ItemLinks } from "../../ui/common/ItemLink";
import { useAction } from "../../ui/useAction";
import { useFormText } from "../../ui/useFormText";
import { useKept } from "../../ui/useKept";
import { visible } from "../../text/visible";
import { COMMENT_MAX } from "./store";
import { ErrorLine } from "../../ui/common/loadStates";

const SHOWN = 3;

/** `by`: as the file has it, where `claude` is the project's agent. */
export const whoText = (by: string, agent: string): string =>
  by === "claude" ? agent : by === "user" ? "You" : visible(by);

/** The buttons already say as much. */
const SAYS_NOTHING = ["created.", "started.", "moved to Done."];

/** In review it is what was done, also when the user has written since. */
export function latestEntry(detail: TaskDetail): TaskLogEntry | null {
  const entries = detail.log.filter((e) => !SAYS_NOTHING.includes(e.text.trim()));
  const done = detail.status === "in_review" ? entries.filter((e) => e.by !== "user") : [];
  return done.at(-1) ?? entries.at(-1) ?? null;
}

export function LogLine({
  projectId,
  entry,
  items,
}: {
  projectId: string;
  entry: TaskLogEntry;
  items?: ItemLinks;
}) {
  const agent = useAgent(projectId);
  return (
    <span className="task-doc__log-line">
      {entry.at && <span className="task-doc__log-at">{visible(entry.at)} </span>}
      {entry.by && (
        <span className={`task-doc__log-by${entry.by === "user" ? " task-doc__log-by--user" : ""}`}>
          {whoText(entry.by, agent.name)}:{" "}
        </span>
      )}
      <LinkedText text={entry.text} items={items} />
    </span>
  );
}

export function TaskLog({
  projectId,
  detail,
  items,
}: {
  projectId: string;
  detail: TaskDetail;
  items?: ItemLinks;
}) {
  const [all, setAll] = useKept(projectId, `task.${detail.id}.log`, isFlag, false);
  const id = useId();
  const newest = [...detail.log].reverse();
  const shown = all ? newest : newest.slice(0, SHOWN);
  if (newest.length === 0) return null;
  return (
    <>
      <ol id={id} className="task-doc__log" reversed aria-label="Log, newest first">
        {shown.map((entry, i) => (
          <li key={newest.length - i}>
            <LogLine projectId={projectId} entry={entry} items={items} />
          </li>
        ))}
      </ol>
      {newest.length > SHOWN && (
        <Button
          className="task-doc__show-all"
          aria-expanded={all}
          aria-controls={id}
          onClick={() => setAll(!all)}
        >
          {all ? "Show the latest" : `Show all ${newest.length}`}
        </Button>
      )}
    </>
  );
}

/** Appended to the log as `user`. */
export function Comment({
  projectId,
  taskId,
  onComment,
  announce,
}: {
  projectId: string;
  taskId: string;
  onComment(text: string): Promise<unknown>;
  announce(text: string): void;
}) {
  const id = useId();
  const [text, setText] = useFormText(projectId, `comment:${taskId}`);
  const { busy, error, setError, run } = useAction();
  const area = useRef<HTMLTextAreaElement>(null);
  const submit = () => {
    const t = text.trim();
    if (t === "") return;
    run(
      () => onComment(t.replace(/\s*\n\s*/g, " ")),
      () => {
        // The button goes away with the text.
        if (document.activeElement?.closest("form")?.contains(area.current)) area.current?.focus();
        setText((now) => (now === text ? "" : now));
        announce("Comment added to the log");
      },
    );
  };
  return (
    <form
      className="task-doc__comment"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={area}
        id={`${id}-c`}
        className="task-doc__text"
        rows={text === "" ? 1 : 3}
        maxLength={COMMENT_MAX}
        value={text}
        aria-label="Comment"
        placeholder="Write a note for the log…"
        aria-invalid={error !== null}
        aria-describedby={error !== null ? `${id}-e` : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && commandKey(e)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {text.trim() !== "" && (
        <div className="task-doc__actions">
          <Button type="submit" title={keyText("Add comment (Mod+Enter)")} busy={busy}>
            {busy ? "Adding…" : "Add comment"}
          </Button>
        </div>
      )}
      {error !== null && (
        <ErrorLine id={`${id}-e`}>Could not add the comment: {visible(error)}</ErrorLine>
      )}
    </form>
  );
}
