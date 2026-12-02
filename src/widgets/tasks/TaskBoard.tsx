// The kanban board of the Tasks window (T-TASK-e; D-200, spec T-TASK-00 "The Tasks window"): one project's tasks in
// five columns — Todo (the backlog in its order: the top one is the next), In Progress, Blocked, In Review and Done
// (the latest DONE_SHOWN) — live as Claude Code moves them (the shared tasks store follows the backend's channel).
//
// - A card shows the ID, the title, the assignee's mark, the labels, a blocked task's reason and the last log line;
//   Enter or a click opens the task (`openTask`: its document in the main window).
// - Dragging a card with the pointer reorders Todo (a line shows the gap) or changes the task's status (the column
//   it is dropped on is marked); into Todo it lands where it is dropped. Blocked asks for the reason first. Escape
//   cancels a drag.
// - Keyboard: the cards are one tab stop with roving focus — Up/Down within a column, Left/Right to the next column
//   with cards, Home/End; Alt+Up / Alt+Down / Alt+Home / Alt+End reorder Todo; Alt+Left / Alt+Right move the task to
//   the previous / next column's status. The context menu (right click, the Menu key, Shift+F10) has every move.
// All task text is untrusted: text nodes only, with invisible / direction characters made visible.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import type { TaskEntry, TaskPosition, TaskStatus } from "../../ipc/types";
import { DONE_SHOWN, STATUS_LABEL, groupTasks, type TasksStore } from "../../state/tasks";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { DialogButton, DialogCard } from "../../ui/common/DialogCard";
import { visible } from "../git/visible";
import { AssigneeMark } from "./TaskRow";
import { dropIndex } from "./TasksTab";
import { LiveNote, TasksUnavailable } from "./TasksWidget";

/** The board's columns, left to right. */
export const COLUMNS: readonly TaskStatus[] = [
  "todo",
  "in_progress",
  "blocked",
  "in_review",
  "done",
];

/** A drag starts after the pointer moved this far (px), as in the Tasks tab. */
const DRAG_THRESHOLD = 4;
/** The longest blocked reason (the protocol's limit). */
const REASON_MAX = 1000;

const EMPTY_TEXT: Record<TaskStatus, string> = {
  todo: "The backlog is empty.",
  in_progress: "Nothing in progress.",
  blocked: "Nothing blocked.",
  in_review: "Nothing waiting for review.",
  done: "Nothing done yet.",
};

/** The cards of each column (Done: the latest DONE_SHOWN) and how many tasks are done in all. */
export function boardColumns(entries: readonly TaskEntry[]): {
  columns: Record<TaskStatus, TaskEntry[]>;
  doneTotal: number;
} {
  const g = groupTasks(entries);
  return {
    columns: {
      todo: g.todo,
      in_progress: g.inProgress,
      blocked: g.blocked,
      in_review: g.inReview,
      done: g.done.slice(0, DONE_SHOWN),
    },
    doneTotal: g.done.length,
  };
}

/** Where a dragged card is over: a column, and in Todo the gap (0 = above the first card). */
export interface DropTarget {
  status: TaskStatus;
  gap: number | null;
}

/** What dropping a card does. */
export type DropAction =
  | { kind: "none" }
  /** Within Todo: the index after the move. */
  | { kind: "reorder"; index: number }
  /** Another column: the new status; into Todo also the index there. */
  | { kind: "status"; status: TaskStatus; index: number | null };

/** The action of dropping `entry` (at `from` in Todo, -1 elsewhere) on `target`. */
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

/** The column `by` steps from `status` (null past either end). */
export function nextColumn(status: TaskStatus, by: -1 | 1): TaskStatus | null {
  return COLUMNS[COLUMNS.indexOf(status) + by] ?? null;
}

/** A log line as a card shows it: "2026-11-29 15:40 claude: started." */
function lastLogText(entry: TaskEntry): string | null {
  const l = entry.lastLog;
  if (!l) return null;
  const head = [l.at, l.by && `${l.by}:`].filter(Boolean).join(" ");
  return head ? `${head} ${l.text}` : l.text;
}

export interface TaskBoardProps {
  projectId: string;
  /** The project's name (the empty and error texts). */
  projectName: string;
  tasks: TasksStore;
  /** Opens a task (its document in the main window). */
  openTask(taskId: string): void;
  /** Reports a failed move. */
  notify(text: string): void;
}

interface Menu {
  x: number;
  y: number;
  entry: TaskEntry;
  keyboard: boolean;
}

export function TaskBoard({ projectId, projectName, tasks, openTask, notify }: TaskBoardProps) {
  const project = useStore(tasks, (s) => s.byProject[projectId]);
  const summary = project?.kind === "ready" ? project.summary : null;
  const { columns, doneTotal } = boardColumns(
    summary && !summary.unavailable ? summary.entries : [],
  );
  const cards = useRef(new Map<string, HTMLButtonElement>());
  const [current, setCurrent] = useState<string | null>(null);
  /** A card to focus once it shows (a keyboard move re-orders the cards or moves one to another column). */
  const refocus = useRef<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  /** A task whose blocked reason is asked for (then the status changes). */
  const [blocking, setBlocking] = useState<TaskEntry | null>(null);

  const all = COLUMNS.flatMap((s) => columns[s].map((e) => e.id));
  const focusId = current !== null && all.includes(current) ? current : (all[0] ?? null);

  useLayoutEffect(() => {
    const id = refocus.current;
    if (id === null) return;
    const el = cards.current.get(id);
    if (!el) return;
    refocus.current = null;
    // Its onFocus makes it the tab stop.
    el.focus();
  });

  const fail = (what: string) => (e: unknown) =>
    notify(`${what}: ${e instanceof Error ? e.message : String(e)}`);

  const reorder = (taskId: string, position: TaskPosition) =>
    tasks
      .getState()
      .reorder(projectId, taskId, position)
      .catch(fail(`Could not move ${taskId}`));

  const setStatus = (
    entry: TaskEntry,
    status: TaskStatus,
    reason?: string,
    index?: number | null,
  ) =>
    tasks
      .getState()
      .setStatus(projectId, entry.id, status, reason)
      .then(
        // Into Todo at the place it was dropped (else it keeps its place in the backlog's order).
        () => (index != null ? reorder(entry.id, { to: "todo", index }) : undefined),
        fail(`Could not set ${entry.id} to ${STATUS_LABEL[status]}`),
      );

  /** Moves a task to `status` (Blocked asks for the reason first). */
  const moveTo = (
    entry: TaskEntry,
    status: TaskStatus,
    index: number | null,
    keyboard: boolean,
  ) => {
    if (status === entry.status) return;
    if (keyboard) refocus.current = entry.id;
    if (status === "blocked") setBlocking(entry);
    else void setStatus(entry, status, undefined, index);
  };

  const step = (entry: TaskEntry, by: -1 | 1) => {
    const todo = columns.todo.map((e) => e.id);
    const at = todo.indexOf(entry.id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= todo.length) return;
    refocus.current = entry.id;
    void reorder(entry.id, { to: "todo", index: to });
  };

  // ---- Dragging with the pointer ----
  const drag = useRef<{
    entry: TaskEntry;
    from: number;
    x: number;
    y: number;
    moving: boolean;
  } | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const lastGap = useRef<number | null>(null);

  /** The column (and Todo gap) under the pointer; null outside the board. */
  const targetAt = (x: number, y: number): DropTarget | null => {
    const under = document.elementFromPoint?.(x, y) ?? null;
    if (!under || !board.current?.contains(under)) return null;
    const column = under.closest<HTMLElement>("[data-board-column]");
    if (!column) return null;
    const status = column.dataset.boardColumn as TaskStatus;
    if (status !== "todo") return { status, gap: null };
    const card = under.closest<HTMLElement>("[data-todo-index]");
    if (!card) {
      // Below the last card (or an empty Todo): the end; between two cards: the gap last shown.
      const list = column.querySelector("ul");
      const last = list?.lastElementChild?.getBoundingClientRect();
      const end = column.querySelectorAll("[data-todo-index]").length;
      return { status, gap: !last || y > last.bottom ? end : (lastGap.current ?? end) };
    }
    const index = Number(card.dataset.todoIndex);
    const r = card.getBoundingClientRect();
    return { status, gap: y < r.top + r.height / 2 ? index : index + 1 };
  };
  const targetRef = useRef(targetAt);
  targetRef.current = targetAt;
  const dropRef = useRef<(entry: TaskEntry, from: number, t: DropTarget | null) => void>(() => {});
  dropRef.current = (entry, from, t) => {
    const action = dropAction(entry, from, t);
    if (action.kind === "reorder") void reorder(entry.id, { to: "todo", index: action.index });
    else if (action.kind === "status") moveTo(entry, action.status, action.index, false);
  };

  useEffect(() => {
    const end = () => {
      drag.current = null;
      lastGap.current = null;
      setDragging(null);
      setTarget(null);
    };
    const swallowClick = () => {
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
    };
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      if (e.buttons === 0) return end();
      if (!d.moving) {
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
        d.moving = true;
        setDragging(d.entry.id);
      }
      const t = targetRef.current(e.clientX, e.clientY);
      if (t?.gap != null) lastGap.current = t.gap;
      setTarget(t);
    };
    const onUp = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const t = d.moving ? targetRef.current(e.clientX, e.clientY) : null;
      const moved = d.moving;
      end();
      if (!moved) return;
      swallowClick();
      dropRef.current(d.entry, d.from, t);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && drag.current?.moving) {
        e.preventDefault();
        swallowClick();
        end();
      }
    };
    const cancel = () => {
      if (drag.current) end();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", onKey);
      drag.current = null;
    };
  }, []);

  if (!project || project.kind === "loading")
    return (
      <p className="board__note" role="status">
        Loading the tasks of {visible(projectName)}…
      </p>
    );
  if (project.kind === "error")
    return (
      <div className="board__note" role="alert">
        <p>
          Could not read the tasks of {visible(projectName)}: {visible(project.message)}
        </p>
        <DialogButton onClick={() => tasks.getState().refresh(projectId)}>Try again</DialogButton>
      </div>
    );
  if (summary?.unavailable)
    return (
      <div className="board__note">
        <TasksUnavailable summary={summary} />
      </div>
    );

  const open = (id: string) => {
    setCurrent(id);
    openTask(id);
  };

  /** Arrow-key movement among the cards: within a column, or to the nearest column with cards. */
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
      for (let s = nextColumn(entry.status, by); s !== null; s = nextColumn(s, by)) {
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

  const menuItems = (entry: TaskEntry): MenuItem[] => {
    const items: MenuItem[] = [{ label: "Open", onSelect: () => open(entry.id) }];
    const todo = columns.todo.map((e) => e.id);
    const at = todo.indexOf(entry.id);
    if (at >= 0) {
      const last = todo.length - 1;
      items.push(
        {
          label: "Move to top",
          hint: "Alt+Home",
          disabled: at === 0,
          onSelect: () => {
            refocus.current = entry.id;
            void reorder(entry.id, { to: "top" });
          },
        },
        { label: "Move up", hint: "Alt+↑", disabled: at === 0, onSelect: () => step(entry, -1) },
        {
          label: "Move down",
          hint: "Alt+↓",
          disabled: at === last,
          onSelect: () => step(entry, 1),
        },
        {
          label: "Move to bottom",
          hint: "Alt+End",
          disabled: at === last,
          onSelect: () => {
            refocus.current = entry.id;
            void reorder(entry.id, { to: "bottom" });
          },
        },
      );
    }
    const before = nextColumn(entry.status, -1);
    const after = nextColumn(entry.status, 1);
    for (const status of COLUMNS) {
      if (status === entry.status) continue;
      items.push({
        label: `Move to ${STATUS_LABEL[status]}${status === "blocked" ? "…" : ""}`,
        hint: status === before ? "Alt+←" : status === after ? "Alt+→" : undefined,
        onSelect: () => moveTo(entry, status, null, true),
      });
    }
    return items;
  };

  const onCardKeyDown = (e: KeyboardEvent<HTMLButtonElement>, entry: TaskEntry) => {
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      setCurrent(entry.id);
      setMenu({ x: r.left + 8, y: r.bottom, entry, keyboard: true });
      return;
    }
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (!e.altKey) {
      navigate(e, entry);
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const status = nextColumn(entry.status, e.key === "ArrowLeft" ? -1 : 1);
      if (status) moveTo(entry, status, null, true);
    } else if (entry.status !== "todo") return;
    else if (e.key === "ArrowUp") step(entry, -1);
    else if (e.key === "ArrowDown") step(entry, 1);
    else if (e.key === "Home" || e.key === "End") {
      refocus.current = entry.id;
      void reorder(entry.id, { to: e.key === "Home" ? "top" : "bottom" });
    } else return;
    e.preventDefault();
    e.stopPropagation();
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
    const log = lastLogText(entry);
    const reason = entry.status === "blocked" ? entry.blockedReason : null;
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
          data-todo-index={todoIndex ?? undefined}
          aria-describedby={`board-${projectId}-hint`}
          title={`${entry.id} — open the task (drag to move it)`}
          onFocus={() => setCurrent(entry.id)}
          onKeyDown={(e) => onCardKeyDown(e, entry)}
          onContextMenu={(e) => {
            e.preventDefault();
            setCurrent(entry.id);
            setMenu({ x: e.clientX, y: e.clientY, entry, keyboard: false });
          }}
          onPointerDown={(e) => {
            suppressClick.current = false;
            if (e.button !== 0) return;
            refocus.current = null;
            drag.current = {
              entry,
              from: columns.todo.findIndex((c) => c.id === entry.id),
              x: e.clientX,
              y: e.clientY,
              moving: false,
            };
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
            <span className="tasks__id">{visible(entry.id)}</span>
            <AssigneeMark assignee={entry.assignee} />
          </span>
          <span className="board__card-title">{visible(entry.title) || entry.id}</span>
          {entry.labels.length > 0 && (
            <span className="tasks__labels">
              {entry.labels.map((l, i) => (
                <span key={`${i}:${l}`} className="tasks__label">
                  {visible(l)}
                </span>
              ))}
            </span>
          )}
          {reason && <span className="tasks__reason">Blocked: {visible(reason)}</span>}
          {log && <span className="board__card-log">{visible(log)}</span>}
        </button>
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
      >
        {COLUMNS.map((status) => {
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
                <span className="tasks__count">{status === "done" ? doneTotal : list.length}</span>
              </h2>
              {list.length > 0 ? (
                <ul className="board__cards">
                  {list.map((e, i) => card(e, status === "todo" ? i : null))}
                </ul>
              ) : (
                <p className="tasks__empty">{EMPTY_TEXT[status]}</p>
              )}
              {status === "done" && doneTotal > DONE_SHOWN && (
                <p className="tasks__empty">
                  The latest {DONE_SHOWN} of {doneTotal}.
                </p>
              )}
            </section>
          );
        })}
      </div>
      {summary && summary.files.length > 0 && (
        <p className="tasks__invalid board__problems" role="note">
          {summary.files.length} task {summary.files.length === 1 ? "file is" : "files are"} not
          valid and not shown (the Tasks tab lists them).
        </p>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`${menu.entry.id} actions`}
          items={menuItems(menu.entry)}
          onClose={() => {
            const { entry, keyboard } = menu;
            setMenu(null);
            if (keyboard && refocus.current === null) refocus.current = entry.id;
          }}
        />
      )}
      {blocking && (
        <BlockDialog
          entry={blocking}
          onBlock={(reason) => {
            setBlocking(null);
            refocus.current = blocking.id;
            void setStatus(blocking, "blocked", reason);
          }}
          onCancel={() => {
            setBlocking(null);
            refocus.current = blocking.id;
          }}
        />
      )}
    </div>
  );
}

/** The reason a task is blocked, asked for before it moves to Blocked. */
function BlockDialog({
  entry,
  onBlock,
  onCancel,
}: {
  entry: TaskEntry;
  onBlock(reason: string): void;
  onCancel(): void;
}) {
  const [reason, setReason] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const submit = () => {
    if (reason.trim() !== "") onBlock(reason.trim());
  };
  return (
    <DialogCard
      modal
      tone="warning"
      title={`Why is ${visible(entry.id)} blocked?`}
      onEscape={onCancel}
      actions={
        <>
          <DialogButton kind="accent" disabled={reason.trim() === ""} onClick={submit}>
            Block
          </DialogButton>
          <DialogButton onClick={onCancel}>Cancel</DialogButton>
        </>
      }
    >
      <p>{visible(entry.title)}</p>
      <input
        ref={input}
        type="text"
        className="board__reason"
        aria-label="The reason"
        placeholder="Waiting for…"
        maxLength={REASON_MAX}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          }
        }}
      />
    </DialogCard>
  );
}
