// The cards are one tab stop with roving focus; every pointer move has a key and a menu entry. All
// task text is untrusted: text nodes only, with invisible and direction characters made visible.
import { useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { useAgent } from "../../state/agents";
import type { TaskEntry, TaskStatus } from "../../ipc/types";
import { STATUS_LABEL, STATUS_ORDER, groupTasks, nextStatus, type TasksStore } from "./store";
import { FolderUnavailable, LoadFailed, Loading } from "../../ui/common/loadStates";
import { visible } from "../../text/visible";
import { useBoardDrag, type DropTarget } from "./useBoardDrag";
import { AssigneeMark, TaskId } from "./TaskRow";
import { dropIndex, LiveNote } from "./TasksTab";
import { whoText } from "./TaskLog";
import { useDoneShown } from "./doneShown";
import { useTaskActions } from "./useTaskActions";
import type { TaskNotify } from "./archiveTask";
import { useHeldRow } from "../../ui/useHeldRow";

function boardColumns(entries: readonly TaskEntry[]): Record<TaskStatus, readonly TaskEntry[]> {
  const g = groupTasks(entries);
  return {
    todo: g.todo,
    in_progress: g.inProgress,
    blocked: g.blocked,
    in_review: g.inReview,
    done: g.done,
  };
}

type DropAction =
  | { kind: "none" }
  /** Within Todo: the index after the move. */
  | { kind: "reorder"; index: number }
  /** Another column; into Todo also the index there. */
  | { kind: "status"; status: TaskStatus; index: number | null };

/** `from` is the index in Todo, -1 elsewhere. */
export function dropAction(entry: TaskEntry, from: number, target: DropTarget | null): DropAction {
  if (!target) return { kind: "none" };
  if (target.status === entry.status) {
    if (entry.status !== "todo" || target.gap === null) return { kind: "none" };
    const to = dropIndex(from, target.gap);
    return to === null ? { kind: "none" } : { kind: "reorder", index: to };
  }
  return {
    kind: "status",
    status: target.status,
    index: target.status === "todo" ? target.gap : null,
  };
}

/** "2026-11-29 15:40 Claude Code: started." */
function lastLogText(entry: TaskEntry, agent: string): string | null {
  const l = entry.lastLog;
  if (!l) return null;
  const head = [l.at, l.by && `${whoText(l.by, agent)}:`].filter(Boolean).join(" ");
  return head ? `${head} ${l.text}` : l.text;
}

interface TaskBoardProps {
  projectId: string;
  /** For the empty and error texts. */
  projectName: string;
  tasks: TasksStore;
  /** The task shown beside the board: its card is marked. */
  opened: string | null;
  openTask(taskId: string): void;
  notify: TaskNotify;
  /** Without it no Copy ID. */
  copy?(text: string): Promise<void>;
}

export function TaskBoard({
  projectId,
  projectName,
  tasks,
  opened,
  openTask,
  notify,
  copy,
}: TaskBoardProps) {
  const agent = useAgent(projectId);
  const project = useStore(tasks, (s) => s.byProject[projectId]);
  const summary = project?.kind === "ready" ? project.summary : null;
  const cards = useRef(new Map<string, HTMLButtonElement>());
  const counted = boardColumns(summary && !summary.unavailable ? summary.entries : []);
  const latest = useDoneShown(counted.done, (id) => cards.current.get(id)?.focus());
  const columns = { ...counted, done: latest.shown };
  const [current, setCurrent] = useState<string | null>(null);
  const all = STATUS_ORDER.flatMap((s) => columns[s].map((e) => e.id));
  const focusId = current !== null && all.includes(current) ? current : (all[0] ?? null);
  const { hold, release } = useHeldRow(all, (id) => {
    cards.current.get(id)?.focus();
    return cards.current.has(id);
  });

  const open = (id: string) => {
    setCurrent(id);
    openTask(id);
  };
  const actions = useTaskActions({
    projectId,
    tasks,
    todoIds: columns.todo.map((e) => e.id),
    order: all,
    open,
    setCurrent,
    focusRow: (id) => {
      const el = cards.current.get(id);
      // Its onFocus makes it the tab stop.
      el?.focus();
      return el !== undefined;
    },
    notify,
    copy,
    columns: true,
  });

  const { board, dragging, target, begin, suppressClick } = useBoardDrag((entry, from, t) => {
    const action = dropAction(entry, from, t);
    if (action.kind === "reorder")
      actions.move(entry.id, { to: "todo", index: action.index }, false);
    else if (action.kind === "status") actions.setStatus(entry, action.status, action.index);
  });

  if (!project || project.kind === "loading") return <Loading className="board__note" />;
  if (project.kind === "error")
    return (
      <LoadFailed
        className="board__note"
        what="the tasks"
        message={project.message}
        retry={() => tasks.getState().refresh(projectId)}
      />
    );
  if (summary?.unavailable)
    return (
      <FolderUnavailable
        folder="tasks"
        className="board__note"
        why={summary.unavailable}
        retry={() => tasks.getState().refresh(projectId)}
      />
    );

  /** Within a column, or to the nearest column with cards. */
  const navigate = (e: KeyboardEvent<HTMLButtonElement>, entry: TaskEntry): boolean => {
    const column = columns[entry.status];
    const at = column.findIndex((c) => c.id === entry.id);
    let next: TaskEntry | undefined;
    if (e.key === "ArrowDown") next = column[Math.min(column.length - 1, at + 1)];
    else if (e.key === "ArrowUp") next = column[Math.max(0, at - 1)];
    else if (e.key === "Home") next = column[0];
    else if (e.key === "End") next = column[column.length - 1];
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const by = e.key === "ArrowLeft" ? -1 : 1;
      for (let s = nextStatus(entry.status, by); s !== null; s = nextStatus(s, by)) {
        const cards = columns[s];
        if (cards.length > 0) {
          next = cards[Math.min(at, cards.length - 1)];
          break;
        }
      }
    } else return false;
    e.preventDefault();
    if (next) {
      setCurrent(next.id);
      cards.current.get(next.id)?.focus();
    }
    return true;
  };

  const onCardKeyDown = (e: KeyboardEvent<HTMLButtonElement>, entry: TaskEntry) => {
    if (actions.onKeyDown(e, entry)) return;
    if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) navigate(e, entry);
  };

  const card = (entry: TaskEntry, todoIndex: number | null) => {
    const todoCount = columns.todo.length;
    const dropHere =
      dragging !== null && target?.status === "todo" && todoIndex !== null && target.gap !== null;
    const classes = [
      "board__card",
      `board__card--${entry.status.replace("_", "-")}`,
      dragging === entry.id ? "board__card--dragging" : "",
      dropHere && target.gap === todoIndex ? "board__card--drop-before" : "",
      dropHere && todoIndex === todoCount - 1 && target.gap === todoCount
        ? "board__card--drop-after"
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    // A blocked one's is why it is blocked: long, and in the opened task.
    const log = entry.status === "blocked" ? null : lastLogText(entry, agent.name);
    return (
      <li key={entry.id}>
        <button
          type="button"
          ref={(el) => {
            if (el) cards.current.set(entry.id, el);
            else cards.current.delete(entry.id);
          }}
          className={classes}
          tabIndex={entry.id === focusId ? 0 : -1}
          data-task-card={entry.id}
          aria-current={entry.id === opened ? "true" : undefined}
          data-todo-index={todoIndex ?? undefined}
          onFocus={() => {
            hold(entry.id);
            setCurrent(entry.id);
          }}
          onBlur={release}
          onKeyDown={(e) => onCardKeyDown(e, entry)}
          onContextMenu={(e) => {
            e.preventDefault();
            actions.openMenu(entry, e.clientX, e.clientY);
          }}
          onPointerDown={(e) => {
            suppressClick.current = false;
            if (e.button !== 0) return;
            actions.refocus.current = null;
            begin({ entry, from: columns.todo.findIndex((c) => c.id === entry.id) }, e);
          }}
          onClick={(e) => {
            if (suppressClick.current) {
              e.preventDefault();
              return;
            }
            open(entry.id);
          }}
        >
          <span className="board__card-head">
            <TaskId id={entry.id} />
            {entry.agent !== null && (
              <span className="board__card-agent" aria-hidden="true">
                {visible(entry.agent)}
              </span>
            )}
            <AssigneeMark projectId={projectId} entry={entry} />
          </span>
          <span className="board__card-title">{visible(entry.title) || entry.id}</span>
          {entry.labels.length > 0 && (
            <span className="tasks__labels">
              {entry.labels.map((l, i) => (
                <span key={`${i}:${l}`} className="tasks__label tag">
                  {visible(l)}
                </span>
              ))}
            </span>
          )}
          {log && <span className="board__card-log">{visible(log)}</span>}
        </button>
        {actions.blockForm(entry)}
      </li>
    );
  };

  const id = (part: string) => `board-${projectId}-${part}`;
  return (
    <div className="board-wrap">
      <LiveNote tasks={tasks} />
      <p id={id("hint")} hidden>
        Arrow keys move between cards. Alt+Left and Alt+Right move the task to the previous or next
        column; in Todo, Alt+Up and Alt+Down reorder the backlog.
      </p>
      <div
        ref={board}
        className={`board${dragging ? " board--dragging" : ""}`}
        role="group"
        aria-label={`Tasks of ${visible(projectName)}`}
        aria-describedby={id("hint")}
      >
        {STATUS_ORDER.map((status) => {
          const list = columns[status];
          const over = dragging !== null && target?.status === status;
          return (
            <section
              key={status}
              className={`board__column board__column--${status.replace("_", "-")}${over ? " board__column--drop" : ""}`}
              data-board-column={status}
              aria-labelledby={id(status)}
            >
              <h2 id={id(status)} className="board__heading">
                {STATUS_LABEL[status]}{" "}
                <span className="tasks__count">{counted[status].length}</span>
              </h2>
              {list.length > 0 && (
                <ul className="board__cards">
                  {list.map((e, i) => card(e, status === "todo" ? i : null))}
                </ul>
              )}
              {status === "done" && latest.more}
            </section>
          );
        })}
      </div>
      {summary && summary.files.length > 0 && (
        <p className="tasks__invalid board__problems" role="note">
          {summary.files.length} invalid task {summary.files.length === 1 ? "file" : "files"}, see
          the Tasks tab
        </p>
      )}
      {actions.overlays}
    </div>
  );
}
