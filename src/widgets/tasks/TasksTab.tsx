// The Tasks tab beside Files and Workspace (T-TASK-d; D-200, spec T-TASK-00 "Top tab"): the project's tasks in five
// groups — In Progress, Blocked, In Review, Todo (the sorted backlog: the top one is the next) and Done (folded, the
// latest DONE_SHOWN). Each row: ID, title, labels, the assignee's mark and a blocked task's reason.
//
// - A row opens the task (Enter or a click: `openTask`, the one opener T-TASK-e turns into the task document).
// - Todo is reordered by dragging a row with the pointer (a line shows where it goes; Escape cancels) and with the
//   keyboard: Alt+Up / Alt+Down move the focused task one place, Alt+Home / Alt+End to the top / bottom; the context
//   menu has the same moves. The new order shows at once (the store's optimistic reorder); only `backlog.yaml` is
//   written.
// - The quick-add field at the top of Todo creates a todo task assigned to Claude Code at the bottom of the backlog.
// - The context menu (right click, the Menu key or Shift+F10) opens the task, moves it, and changes its status;
//   Blocked asks for the reason in a line under the row. A done task is archived from it, and any task deleted after a
//   confirmation (TASK-000050).
// - Archived (folded, at the bottom; TASK-000050): the tasks in `tasks/archive/`, read when unfolded (and again when
//   their number changes); a row opens the task read-only.
// - The rows are one tab stop with roving focus (Up/Down, Home/End), as in the Decisions widget.
// All task text is untrusted: text nodes only, with invisible / direction characters made visible.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { TaskEntry, TaskPosition, TaskStatus, TasksSummary } from "../../ipc/types";
import { DONE_SHOWN, groupTasks, STATUS_LABEL } from "../../state/tasks";
import { DeleteTaskDialog } from "./DeleteTaskDialog";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { selectableRow } from "../../ui/selection";
import { visible } from "../git/visible";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { TaskRowContent } from "./TaskRow";
import { LiveNote, TasksUnavailable, type TasksWidgetServices } from "./TasksWidget";
import { useTaskRows } from "./useTaskRows";

/** A drag starts after the pointer moved this far (px), as in the Explorer. */
const DRAG_THRESHOLD = 4;
/** The longest title quick-add takes (the protocol's limit). */
export const TITLE_MAX = 200;
/** The longest blocked reason (the protocol's limit). */
const REASON_MAX = 1000;

/**
 * The Todo index a task dragged from index `from` gets when dropped in gap `gap` (0 = above the first row, n = below
 * the last): the index after the move, as `task_reorder` takes it; null when it would not move.
 */
export function dropIndex(from: number, gap: number): number | null {
  const to = gap > from ? gap - 1 : gap;
  return to === from ? null : to;
}

interface Menu {
  x: number;
  y: number;
  entry: TaskEntry;
  /** Opened from the keyboard: the focus goes back to the row afterwards. */
  keyboard: boolean;
}

const GROUPS: { key: "inProgress" | "blocked" | "inReview"; status: TaskStatus; none: string }[] = [
  { key: "inProgress", status: "in_progress", none: "Nothing in progress." },
  { key: "blocked", status: "blocked", none: "Nothing blocked." },
  { key: "inReview", status: "in_review", none: "Nothing waiting for review." },
];

/** The status a menu item sets, in words ("Set to In Review"). */
const STATUS_ITEMS: TaskStatus[] = ["todo", "in_progress", "in_review", "blocked", "done"];

function TasksTabBody({
  projectId,
  data,
  services,
}: WidgetBodyProps<TasksSummary> & { services: TasksWidgetServices }) {
  const groups = groupTasks(data.unavailable ? [] : data.entries);
  const [doneOpen, setDoneOpen] = useState(false);
  const done = doneOpen ? groups.done.slice(0, DONE_SHOWN) : [];
  const archivedCount = data.unavailable ? 0 : data.counts.archived;
  const archive = useArchived(services, projectId, archivedCount);
  const archivedShown = archive.open && archive.list.kind === "ready" ? archive.list.entries : [];
  const order = [
    ...groups.inProgress,
    ...groups.blocked,
    ...groups.inReview,
    ...groups.todo,
    ...done,
    ...archivedShown,
  ].map((e) => e.id);
  const rows = useTaskRows(projectId, order);
  const [menu, setMenu] = useState<Menu | null>(null);
  /** The task whose blocked reason is being asked for. */
  const [blocking, setBlocking] = useState<string | null>(null);
  /** The task whose deletion is being confirmed. */
  const [deleting, setDeleting] = useState<TaskEntry | null>(null);
  /** A row to focus after the next render (a keyboard move re-orders the rows). */
  const refocus = useRef<string | null>(null);
  const todoIds = groups.todo.map((e) => e.id);

  useLayoutEffect(() => {
    const id = refocus.current;
    if (id === null) return;
    refocus.current = null;
    rows.rowOf(id)?.focus();
  });

  const fail = (what: string) => (e: unknown) =>
    services.notify?.(`${what}: ${e instanceof Error ? e.message : String(e)}`);

  const move = (taskId: string, position: TaskPosition, keyboard: boolean) => {
    if (keyboard) refocus.current = taskId;
    services.tasks
      .getState()
      .reorder(projectId, taskId, position)
      .catch(fail(`Could not move ${taskId}`));
  };
  /** Alt+Up / Alt+Down: one place in Todo (nothing at the ends). */
  const step = (entry: TaskEntry, by: -1 | 1, keyboard: boolean) => {
    const at = todoIds.indexOf(entry.id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= todoIds.length) return;
    move(entry.id, { to: "todo", index: to }, keyboard);
  };
  const setStatus = (entry: TaskEntry, status: TaskStatus, reason?: string) => {
    services.tasks
      .getState()
      .setStatus(projectId, entry.id, status, reason)
      .catch(fail(`Could not set ${entry.id} to ${STATUS_LABEL[status]}`));
  };
  const open = (id: string) => {
    rows.setCurrent(id);
    services.openTask(projectId, id);
  };
  const archiveTask = (entry: TaskEntry) => {
    services.tasks
      .getState()
      .archive(projectId, entry.id)
      .catch(fail(`Could not archive ${entry.id}`));
  };

  // ---- Reordering Todo by dragging with the pointer ----
  const drag = useRef<{ id: string; from: number; x: number; y: number; moving: boolean } | null>(
    null,
  );
  const suppressClick = useRef(false);
  const todoList = useRef<HTMLUListElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [gap, setGap] = useState<number | null>(null);
  const todoRef = useRef(todoIds);
  todoRef.current = todoIds;
  const moveRef = useRef(move);
  moveRef.current = move;

  /** The last gap shown: kept while the pointer is over the space between two rows. */
  const lastGap = useRef<number | null>(null);
  /** The gap under the pointer: before the row it is over (its upper half) or after it; null outside Todo. */
  const gapAt = (x: number, y: number): number | null => {
    const under = document.elementFromPoint?.(x, y) ?? null;
    const list = todoList.current;
    if (!under || !list || !list.contains(under)) return null;
    const rowEl = under.closest<HTMLElement>("[data-todo-index]");
    if (!rowEl) return lastGap.current;
    const index = Number(rowEl.dataset.todoIndex);
    const r = rowEl.getBoundingClientRect();
    return y < r.top + r.height / 2 ? index : index + 1;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, entry: TaskEntry) => {
    suppressClick.current = false;
    if (e.button !== 0) return;
    drag.current = {
      id: entry.id,
      from: todoRef.current.indexOf(entry.id),
      x: e.clientX,
      y: e.clientY,
      moving: false,
    };
  };

  useEffect(() => {
    const end = () => {
      drag.current = null;
      lastGap.current = null;
      setDragging(null);
      setGap(null);
    };
    const swallowClick = () => {
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
    };
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      if (e.buttons === 0) {
        end();
        return;
      }
      if (!d.moving) {
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
        d.moving = true;
        setDragging(d.id);
      }
      lastGap.current = gapAt(e.clientX, e.clientY);
      setGap(lastGap.current);
    };
    const onUp = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const target = d.moving ? gapAt(e.clientX, e.clientY) : null;
      const wasMoving = d.moving;
      end();
      if (!wasMoving) return;
      swallowClick();
      const to = target === null ? null : dropIndex(d.from, target);
      if (to === null) return;
      moveRef.current(d.id, { to: "todo", index: to }, false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && drag.current?.moving) {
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

  if (data.unavailable) return <TasksUnavailable summary={data} />;

  const menuItems = (entry: TaskEntry): MenuItem[] => {
    const items: MenuItem[] = [{ label: "Open", onSelect: () => open(entry.id) }];
    const at = todoIds.indexOf(entry.id);
    if (at >= 0) {
      const last = todoIds.length - 1;
      items.push(
        {
          label: "Move to top",
          hint: "Alt+Home",
          disabled: at === 0,
          onSelect: () => move(entry.id, { to: "top" }, true),
        },
        {
          label: "Move up",
          hint: "Alt+↑",
          disabled: at === 0,
          onSelect: () => step(entry, -1, true),
        },
        {
          label: "Move down",
          hint: "Alt+↓",
          disabled: at === last,
          onSelect: () => step(entry, 1, true),
        },
        {
          label: "Move to bottom",
          hint: "Alt+End",
          disabled: at === last,
          onSelect: () => move(entry.id, { to: "bottom" }, true),
        },
      );
    }
    for (const status of STATUS_ITEMS) {
      if (status === entry.status) continue;
      items.push({
        label: status === "blocked" ? "Set to Blocked…" : `Set to ${STATUS_LABEL[status]}`,
        onSelect: () => (status === "blocked" ? setBlocking(entry.id) : setStatus(entry, status)),
      });
    }
    if (entry.status === "done")
      items.push({ label: "Archive", onSelect: () => archiveTask(entry) });
    items.push({
      label: "Delete…",
      onSelect: () => {
        // The menu (closed first) asked for its row back: the card takes the focus instead.
        refocus.current = null;
        setDeleting(entry);
      },
    });
    return items;
  };

  const openMenu = (entry: TaskEntry, x: number, y: number, keyboard: boolean) => {
    rows.setCurrent(entry.id);
    setMenu({ x, y, entry, keyboard });
  };

  const onRowKeyDown = (e: KeyboardEvent<HTMLButtonElement>, entry: TaskEntry) => {
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      openMenu(entry, r.left + 8, r.bottom, true);
      return;
    }
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || entry.status !== "todo") return;
    if (e.key === "ArrowUp") step(entry, -1, true);
    else if (e.key === "ArrowDown") step(entry, 1, true);
    else if (e.key === "Home") move(entry.id, { to: "top" }, true);
    else if (e.key === "End") move(entry.id, { to: "bottom" }, true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const row = (entry: TaskEntry, todoIndex: number | null) => {
    const todo = todoIndex !== null;
    const classes = [
      "tasks__row",
      `tasks__row--${entry.status.replace("_", "-")}`,
      dragging === entry.id ? "tasks__row--dragging" : "",
      dragging !== null && gap === todoIndex ? "tasks__row--drop-before" : "",
      dragging !== null && todo && todoIndex === todoIds.length - 1 && gap === todoIds.length
        ? "tasks__row--drop-after"
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    const click = (e: ReactMouseEvent<HTMLButtonElement>) => {
      if (suppressClick.current) {
        e.preventDefault();
        return;
      }
      open(entry.id);
    };
    return (
      <li key={entry.id}>
        <button
          type="button"
          ref={rows.rowRef(entry.id)}
          className={classes}
          tabIndex={entry.id === rows.focusId ? 0 : -1}
          data-task-row={entry.id}
          data-todo-index={todo ? todoIndex : undefined}
          title={`${entry.id} — open the task${todo ? " (drag or Alt+↑ / Alt+↓ to reorder)" : ""}`}
          aria-describedby={todo ? `tasks-${projectId}-reorder-hint` : undefined}
          onFocus={() => rows.setCurrent(entry.id)}
          onKeyDown={(e) => onRowKeyDown(e, entry)}
          onContextMenu={(e) => {
            e.preventDefault();
            openMenu(entry, e.clientX, e.clientY, false);
          }}
          onPointerDown={todo ? (e) => onPointerDown(e, entry) : undefined}
          // Rows that cannot be dragged keep their text selectable (T-INV-13); a drag would select text in Todo.
          {...(todo ? { onClick: click } : selectableRow(click))}
        >
          <TaskRowContent entry={entry} />
        </button>
        {blocking === entry.id && (
          <BlockForm
            entry={entry}
            onBlock={(reason) => {
              setBlocking(null);
              refocus.current = entry.id;
              setStatus(entry, "blocked", reason);
            }}
            onCancel={() => {
              setBlocking(null);
              refocus.current = entry.id;
            }}
          />
        )}
      </li>
    );
  };

  const heading = (id: string, title: string, count: number) => (
    <h3 id={id} className="tasks__heading">
      {title} <span className="tasks__count">{count}</span>
    </h3>
  );

  const { counts } = data;
  const id = (part: string) => `tasks-${projectId}-${part}`;
  return (
    <div className="tasks tasks--tab">
      <LiveNote tasks={services.tasks} />
      <p id={id("reorder-hint")} hidden>
        Alt+Up and Alt+Down move the task in the backlog; Alt+Home and Alt+End to the top or bottom.
      </p>
      <div
        className="tasks__lists"
        onKeyDown={(e) => {
          if (e.target instanceof HTMLButtonElement && e.target.dataset.taskRow !== undefined)
            rows.navigate(e);
        }}
      >
        {GROUPS.map(({ key, status, none }) => (
          <section
            key={key}
            className={`tasks__group tasks__group--${status.replace("_", "-")}`}
            aria-labelledby={id(status)}
          >
            {heading(id(status), STATUS_LABEL[status], groups[key].length)}
            {groups[key].length > 0 ? (
              <ul className="tasks__list">{groups[key].map((e) => row(e, null))}</ul>
            ) : (
              <p className="tasks__empty">{none}</p>
            )}
          </section>
        ))}
        <section className="tasks__group tasks__group--todo" aria-labelledby={id("todo")}>
          {heading(id("todo"), STATUS_LABEL.todo, groups.todo.length)}
          <QuickAdd projectId={projectId} services={services} />
          {groups.todo.length > 0 ? (
            <ul
              ref={todoList}
              className={`tasks__list tasks__list--todo${dragging ? " tasks__list--dragging" : ""}`}
            >
              {groups.todo.map((e, i) => row(e, i))}
            </ul>
          ) : (
            <p className="tasks__empty">
              The backlog is empty. Claude Code adds tasks with <code>kodare-task new</code>.
            </p>
          )}
        </section>
        <section className="tasks__group tasks__group--done" aria-labelledby={id("done")}>
          <h3 id={id("done")} className="tasks__heading">
            <button
              type="button"
              className="tasks__fold"
              aria-expanded={doneOpen}
              aria-controls={id("done-list")}
              onClick={() => setDoneOpen((o) => !o)}
            >
              <span className="tasks__chevron" aria-hidden="true">
                {doneOpen ? "▾" : "▸"}
              </span>
              {STATUS_LABEL.done} <span className="tasks__count">{groups.done.length}</span>
            </button>
          </h3>
          <div id={id("done-list")} hidden={!doneOpen}>
            {done.length > 0 && <ul className="tasks__list">{done.map((e) => row(e, null))}</ul>}
            {doneOpen && groups.done.length > DONE_SHOWN && (
              <p className="tasks__empty">
                The latest {DONE_SHOWN} of {groups.done.length}.
              </p>
            )}
            {doneOpen && groups.done.length === 0 && <p className="tasks__empty">None yet.</p>}
          </div>
        </section>
        <section className="tasks__group tasks__group--archived" aria-labelledby={id("archived")}>
          <h3 id={id("archived")} className="tasks__heading">
            <button
              type="button"
              className="tasks__fold"
              aria-expanded={archive.open}
              aria-controls={id("archived-list")}
              onClick={archive.toggle}
            >
              <span className="tasks__chevron" aria-hidden="true">
                {archive.open ? "▾" : "▸"}
              </span>
              Archived <span className="tasks__count">{archivedCount}</span>
            </button>
          </h3>
          <div id={id("archived-list")} hidden={!archive.open}>
            {archive.open && archive.list.kind === "loading" && (
              <p className="tasks__empty">Reading the archive…</p>
            )}
            {archive.open && archive.list.kind === "error" && (
              <p className="tasks__invalid" role="alert">
                Could not read <code>tasks/archive/</code>: {visible(archive.list.message)}
              </p>
            )}
            {archivedShown.length > 0 && (
              <ul className="tasks__list">
                {archivedShown.map((e) => (
                  <li key={e.id}>
                    <button
                      type="button"
                      ref={rows.rowRef(e.id)}
                      className="tasks__row tasks__row--done tasks__row--archived"
                      tabIndex={e.id === rows.focusId ? 0 : -1}
                      data-task-row={e.id}
                      title={`${e.id} — open the archived task (read-only)`}
                      onFocus={() => rows.setCurrent(e.id)}
                      {...selectableRow(() => open(e.id))}
                    >
                      <TaskRowContent entry={e} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {archive.open && archive.list.kind === "ready" && archivedShown.length === 0 && (
              <p className="tasks__empty">
                Nothing archived yet. Done tasks are archived after the days set in Settings ›
                General, or from a done task&apos;s menu.
              </p>
            )}
          </div>
        </section>
      </div>
      {(counts.invalid > 0 || data.files.length > 0) && (
        <section className="tasks__group" aria-label="Invalid task files">
          <p className="tasks__invalid">
            {data.files.length} task {data.files.length === 1 ? "file is" : "files are"} not valid
            and not shown:
          </p>
          <ul className="tasks__problems">
            {data.files.map((f) => (
              <li key={f.name}>
                <code>{visible(f.name)}</code>
                {" — "}
                {visible(f.detail ?? f.problems[0]?.message ?? f.status)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {data.backlogProblems.length > 0 && (
        <p className="tasks__invalid" role="note">
          <code>tasks/backlog.yaml</code> has {data.backlogProblems.length}{" "}
          {data.backlogProblems.length === 1 ? "problem" : "problems"} (
          {visible(data.backlogProblems[0]!.message)}); its usable entries still count.
        </p>
      )}
      {services.openWindow && (
        <div className="tasks__footer">
          <button type="button" onClick={() => services.openWindow!(projectId)}>
            Open Tasks window
          </button>
        </div>
      )}
      {deleting && (
        <DeleteTaskDialog
          taskId={deleting.id}
          title={deleting.title}
          done={deleting.status === "done"}
          onDelete={() => services.tasks.getState().delete(projectId, deleting.id, deleting.sha256)}
          onClose={(deleted) => {
            const id = deleting.id;
            setDeleting(null);
            if (!deleted) refocus.current = id;
          }}
        />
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
    </div>
  );
}

/** The archived tasks as the tab shows them: read when unfolded. */
type ArchivedList =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; entries: TaskEntry[] }
  | { kind: "error"; message: string };

/** The Archived group's state: folded or not, and the list read from the archive while unfolded (read again when the
 * number of archived tasks changes). */
function useArchived(services: TasksWidgetServices, projectId: string, count: number) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<ArchivedList>({ kind: "idle" });
  useEffect(() => {
    if (!open) return;
    let live = true;
    setList((l) => (l.kind === "ready" ? l : { kind: "loading" }));
    services.tasks
      .getState()
      .archived(projectId)
      .then(
        (entries) => live && setList({ kind: "ready", entries }),
        (e: unknown) =>
          live && setList({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
      );
    return () => {
      live = false;
    };
  }, [open, services, projectId, count]);
  return { open, list, toggle: () => setOpen((o) => !o) };
}

/** Quick-add at the top of Todo: a title, Enter; a new todo task for Claude Code at the bottom of the backlog. */
function QuickAdd({ projectId, services }: { projectId: string; services: TasksWidgetServices }) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorId = `tasks-${projectId}-add-error`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = title.trim();
    if (text === "" || busy) return;
    setBusy(true);
    setError(null);
    services.tasks
      .getState()
      .create(projectId, text)
      .then(
        () => setTitle(""),
        (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <form className="tasks__add" onSubmit={submit}>
      <input
        type="text"
        className="tasks__add-input"
        aria-label="New task title"
        placeholder="Add a task to the backlog…"
        maxLength={TITLE_MAX}
        value={title}
        aria-invalid={error !== null}
        aria-describedby={error !== null ? errorId : undefined}
        onChange={(e) => {
          setTitle(e.target.value);
          setError(null);
        }}
      />
      <button type="submit" disabled={busy || title.trim() === ""}>
        {busy ? "Adding…" : "Add"}
      </button>
      {error !== null && (
        <p id={errorId} className="tasks__add-error" role="alert">
          Could not add the task: {visible(error)}
        </p>
      )}
    </form>
  );
}

/** The reason a task is blocked, asked for in a line under its row (Enter blocks it, Escape cancels). */
function BlockForm({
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
  return (
    <form
      className="tasks__block"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim() !== "") onBlock(reason.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <input
        ref={input}
        type="text"
        aria-label={`Why is ${entry.id} blocked?`}
        placeholder="Why is it blocked?"
        maxLength={REASON_MAX}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <button type="submit" disabled={reason.trim() === ""}>
        Block
      </button>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

/** The Tasks tab's content over the tasks store's per-project sources (shown in a WidgetFrame of its own). */
export function tasksTab(services: TasksWidgetServices): WidgetDefinition {
  function Body(props: WidgetBodyProps<TasksSummary>) {
    return <TasksTabBody {...props} services={services} />;
  }
  return defineWidget<TasksSummary>({
    id: "tasks",
    title: "Tasks",
    source: (projectId) => services.tasks.getState().sourceOf(projectId),
    count: () => null,
    isEmpty: () => false,
    emptyText: "",
    Body,
  });
}
