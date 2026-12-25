// The rows are one tab stop with roving focus; every pointer move has a key and a menu entry. All
// task text is untrusted: text nodes only, with invisible and direction characters made visible.
import { Twisty } from "../../ui/common/Twisty";
import { Button } from "../../ui/common/Button";
import { errorText } from "../../ipc/errors";
import {
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { useStore, type StoreApi } from "zustand";
import type { TaskEntry, TaskStatus, TasksSummary } from "../../ipc/types";
import { useDoneShown } from "./doneShown";
import { groupTasks, STATUS_LABEL, TITLE_MAX, type TasksStore } from "./store";
import { taskEdits } from "./taskEdits";
import { useAgent } from "../../state/agents";
import { taskViewOf, viewTabId, type DocumentsModel } from "../../state/documents";
import { isFlag } from "../../state/keptView";
import { ErrorLine, FolderUnavailable, LiveFailedNote, Loading } from "../../ui/common/loadStates";
import { previewRow } from "../../ui/selection";
import { usePointerDrag } from "../../ui/usePointerDrag";
import { useAction } from "../../ui/useAction";
import { announce } from "../../ui/announce";
import { useKept } from "../../ui/useKept";
import { useFormText } from "../../ui/useFormText";
import { useRead } from "../../ui/useRead";
import { visible } from "../../text/visible";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../../widgets/registry";
import { TaskRowContent } from "./TaskRow";
import { useListRows } from "../../ui/useListRows";
import { useTaskActions } from "./useTaskActions";
import type { TaskNotify } from "./archiveTask";

export interface TasksServices {
  tasks: TasksStore;
  /** The row of the task that is the active tab there is marked. */
  documents(projectId: string): StoreApi<DocumentsModel>;
  /** `keep` false: as a preview, which the next one replaces. */
  openTask(projectId: string, taskId: string, options?: { keep?: boolean }): void;
  /** Without it no button. */
  openWindow?(projectId: string): void;
  notify?: TaskNotify;
  /** "Create folders" on the project's AI workspace. */
  initialize?(projectId: string): Promise<unknown>;
  /** Settings › Project, where the AI workspace is set up. */
  openSettings?(projectId: string): void;
  /** Without it no Copy ID. */
  copy?(text: string): Promise<void>;
}

/** The channel could not be set up. */
export function LiveNote({ tasks }: { tasks: TasksStore }) {
  const live = useStore(tasks, (s) => s.live);
  if (live.kind !== "failed") return null;
  return <LiveFailedNote message={live.message} />;
}

/**
 * `gap`: 0 = above the first row, n = below the last. Returns the index after the move, as
 * `task_reorder` takes it; null when it would not move.
 */
export function dropIndex(from: number, gap: number): number | null {
  const to = gap > from ? gap - 1 : gap;
  return to === from ? null : to;
}

const GROUPS: { key: "inProgress" | "blocked" | "inReview"; status: TaskStatus }[] = [
  { key: "inProgress", status: "in_progress" },
  { key: "blocked", status: "blocked" },
  { key: "inReview", status: "in_review" },
];

function TasksTabBody({
  projectId,
  data,
  services,
}: WidgetBodyProps<TasksSummary> & { services: TasksServices }) {
  const agent = useAgent(projectId);
  const activeTab = useStore(services.documents(projectId), (s) => s.activeId);
  const current = (id: string) => (activeTab === viewTabId(taskViewOf(id)) ? "true" : undefined);
  const groups = groupTasks(data.unavailable ? [] : data.entries);
  const [doneOpen, setDoneOpen] = useKept(projectId, "tasks.done", isFlag, false);
  const latest = useDoneShown(groups.done, (id) => rows.rowOf(id)?.focus());
  const done = doneOpen ? latest.shown : [];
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
  const newTask = useRef<HTMLInputElement>(null);
  const rows = useListRows("task", projectId, "tasks.row", order, () => newTask.current?.focus());
  const todoIds = groups.todo.map((e) => e.id);
  const open = (id: string, keep = true) => {
    rows.setCurrent(id);
    services.openTask(projectId, id, { keep });
  };
  const actions = useTaskActions({
    projectId,
    tasks: services.tasks,
    todoIds,
    order,
    archivedIds: archivedShown.map((e) => e.id),
    open,
    setCurrent: rows.setCurrent,
    focusRow: (id) => {
      rows.rowOf(id)?.focus();
      return true;
    },
    notify: services.notify,
    copy: services.copy,
    none: () => newTask.current?.focus(),
  });

  const todoList = useRef<HTMLUListElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [gap, setGap] = useState<number | null>(null);
  const todoRef = useRef(todoIds);
  todoRef.current = todoIds;
  const moveRef = useRef(actions.move);
  moveRef.current = actions.move;

  /** Kept while the pointer is over the space between two rows. */
  const lastGap = useRef<number | null>(null);
  /** Before the row under the pointer (its upper half) or after it; null outside Todo. */
  const gapAt = (x: number, y: number): number | null => {
    const under = document.elementFromPoint(x, y) ?? null;
    const list = todoList.current;
    if (!under || !list || !list.contains(under)) return null;
    const rowEl = under.closest<HTMLElement>("[data-todo-index]");
    if (!rowEl) return lastGap.current;
    const index = Number(rowEl.dataset.todoIndex);
    const r = rowEl.getBoundingClientRect();
    return y < r.top + r.height / 2 ? index : index + 1;
  };

  const { begin, suppressClick } = usePointerDrag<{ id: string; from: number }>({
    onStart: (d) => setDragging(d.id),
    onMove: (_d, e) => {
      lastGap.current = gapAt(e.clientX, e.clientY);
      setGap(lastGap.current);
    },
    onDrop: (d, e) => {
      const target = gapAt(e.clientX, e.clientY);
      const to = target === null ? null : dropIndex(d.from, target);
      if (to !== null) moveRef.current(d.id, { to: "todo", index: to }, false);
    },
    onEnd: () => {
      lastGap.current = null;
      setDragging(null);
      setGap(null);
    },
  });

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, entry: TaskEntry) => {
    suppressClick.current = false;
    if (e.button !== 0) return;
    begin({ id: entry.id, from: todoRef.current.indexOf(entry.id) }, e);
  };

  if (data.unavailable)
    return (
      <FolderUnavailable
        folder="tasks"
        className="widget__note"
        why={data.unavailable}
        create={services.initialize && (() => services.initialize!(projectId))}
        openSettings={services.openSettings && (() => services.openSettings!(projectId))}
        retry={() => services.tasks.getState().refresh(projectId)}
      />
    );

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
    const { onClick, ...asRow } = previewRow<HTMLButtonElement>((keep) => open(entry.id, keep));
    const click = (e: ReactMouseEvent<HTMLButtonElement>) => {
      if (suppressClick.current) e.preventDefault();
      else onClick(e);
    };
    return (
      <li key={entry.id}>
        <button
          type="button"
          ref={rows.rowRef(entry.id)}
          className={classes}
          tabIndex={entry.id === rows.focusId ? 0 : -1}
          data-task-row={entry.id}
          aria-current={current(entry.id)}
          data-todo-index={todo ? todoIndex : undefined}
          onFocus={() => rows.onFocus(entry.id)}
          onBlur={rows.onBlur}
          onKeyDown={(e) => actions.onKeyDown(e, entry)}
          onContextMenu={(e) => {
            e.preventDefault();
            actions.openMenu(entry, e.clientX, e.clientY);
          }}
          onPointerDown={todo ? (e) => onPointerDown(e, entry) : undefined}
          // Rows that cannot be dragged keep their text selectable; a drag would select text in
          // Todo.
          {...asRow}
          {...(todo ? { "data-selectable-row": undefined } : {})}
          onClick={click}
        >
          <TaskRowContent projectId={projectId} entry={entry} />
        </button>
        {actions.blockForm(entry)}
      </li>
    );
  };

  const heading = (id: string, title: string, count: number) => (
    <h3 id={id} className="tasks__heading">
      {title} <span className="tasks__count">{count}</span>
    </h3>
  );

  const { counts } = data;
  const noneStarted =
    counts.inProgress + counts.blocked + counts.inReview + counts.done + counts.archived === 0;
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
        {GROUPS.map(({ key, status }) => (
          <section
            key={key}
            className={`tasks__group tasks__group--${status.replace("_", "-")}`}
            aria-labelledby={id(status)}
          >
            {heading(id(status), STATUS_LABEL[status], groups[key].length)}
            {groups[key].length > 0 && (
              <ul className="tasks__list">{groups[key].map((e) => row(e, null))}</ul>
            )}
          </section>
        ))}
        <section className="tasks__group tasks__group--todo" aria-labelledby={id("todo")}>
          {heading(id("todo"), STATUS_LABEL.todo, groups.todo.length)}
          <QuickAdd projectId={projectId} services={services} field={newTask} />
          {noneStarted && groups.todo.length > 0 && (
            <p className="tasks__empty">
              {agent.name} does not begin by itself: ask it in the terminal to take the top task.
            </p>
          )}
          {groups.todo.length > 0 ? (
            <ul
              ref={todoList}
              aria-describedby={id("reorder-hint")}
              className={`tasks__list tasks__list--todo${dragging ? " tasks__list--dragging" : ""}`}
            >
              {groups.todo.map((e, i) => row(e, i))}
            </ul>
          ) : null}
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
              <Twisty open={doneOpen} />
              {STATUS_LABEL.done} <span className="tasks__count">{groups.done.length}</span>
            </button>
          </h3>
          <div id={id("done-list")} hidden={!doneOpen}>
            {done.length > 0 && <ul className="tasks__list">{done.map((e) => row(e, null))}</ul>}
            {doneOpen && latest.more}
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
              <Twisty open={archive.open} />
              Archived <span className="tasks__count">{archivedCount}</span>
            </button>
          </h3>
          <div id={id("archived-list")} hidden={!archive.open}>
            {archive.open && archive.list.kind === "loading" && (
              <Loading className="tasks__empty" />
            )}
            {archive.open && archive.list.kind === "error" && (
              <ErrorLine>
                Could not read <code>tasks/archive/</code>: {visible(archive.list.message)}
              </ErrorLine>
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
                      aria-current={current(e.id)}
                      onFocus={() => rows.onFocus(e.id)}
                      onBlur={rows.onBlur}
                      onKeyDown={(k) => actions.onKeyDown(k, e)}
                      onContextMenu={(m) => {
                        m.preventDefault();
                        actions.openMenu(e, m.clientX, m.clientY);
                      }}
                      {...previewRow((keep) => open(e.id, keep))}
                    >
                      <TaskRowContent projectId={projectId} entry={e} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
      {(counts.invalid > 0 || data.files.length > 0) && (
        <section className="tasks__group" aria-label="Invalid task files">
          <p className="tasks__invalid">
            {data.files.length} invalid task {data.files.length === 1 ? "file" : "files"}, not
            shown:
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
          <code>tasks/backlog.yaml</code>: {data.backlogProblems.length}{" "}
          {data.backlogProblems.length === 1 ? "problem" : "problems"} (
          {visible(data.backlogProblems[0]!.message)})
        </p>
      )}
      {services.openWindow && (
        <div className="tasks__footer">
          <Button title="Opens in its own window" onClick={() => services.openWindow!(projectId)}>
            Tasks window
          </Button>
        </div>
      )}
      {actions.overlays}
    </div>
  );
}

type ArchivedList =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; entries: TaskEntry[] }
  | { kind: "error"; message: string };

/** Read from the archive while unfolded, and again when `count` changes. */
function useArchived(services: TasksServices, projectId: string, count: number) {
  const [open, setOpen] = useKept(projectId, "tasks.archived", isFlag, false);
  const read = useRead(
    () => (open ? services.tasks.getState().archived(projectId) : Promise.resolve(undefined)),
    [open, services, projectId, count],
  );
  const list: ArchivedList = !open
    ? { kind: "idle" }
    : read.failed
      ? { kind: "error", message: errorText(read.error) }
      : read.data
        ? { kind: "ready", entries: read.data }
        : { kind: "loading" };
  return { open, list, toggle: () => setOpen((o) => !o) };
}

/** A new todo task for Claude Code, at the bottom of the backlog. */
function QuickAdd({
  projectId,
  services,
  field,
}: {
  projectId: string;
  services: TasksServices;
  field: RefObject<HTMLInputElement | null>;
}) {
  const [title, setTitle] = useFormText(projectId, "new-task");
  const { busy, error, setError, run } = useAction();
  const add = useRef<HTMLButtonElement>(null);
  const errorId = `tasks-${projectId}-add-error`;
  const submit = (e: FormEvent | KeyboardEvent, describe = false) => {
    e.preventDefault();
    const text = title.trim();
    if (text === "") return;
    run(
      () => services.tasks.getState().create(projectId, text),
      (task) => {
        // Empty again, Add is disabled and would drop the focus.
        if (document.activeElement === add.current) field.current?.focus();
        setTitle((now) => (now === title ? "" : now));
        announce(`Added ${task.id}`);
        if (!describe) return;
        taskEdits.getState().describe(projectId, task.id);
        services.openTask(projectId, task.id);
      },
    );
  };
  return (
    <form className="tasks__add" onSubmit={submit}>
      <input
        ref={field}
        type="text"
        className="tasks__add-input"
        aria-label="New task title"
        placeholder="New task…"
        maxLength={TITLE_MAX}
        value={title}
        aria-invalid={error !== null}
        aria-describedby={error !== null ? errorId : undefined}
        onChange={(e) => {
          setTitle(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.shiftKey && !e.nativeEvent.isComposing) submit(e, true);
        }}
      />
      <Button ref={add} type="submit" busy={busy} disabled={title.trim() === ""}>
        {busy ? "Adding…" : "Add"}
      </Button>
      {title.trim() !== "" && (
        <Button
          className="tasks__add-describe"
          title="Add it and write its description (Shift+Enter)"
          busy={busy}
          onClick={(e) => submit(e, true)}
        >
          Add and describe…
        </Button>
      )}
      {error !== null && (
        <ErrorLine id={errorId} className="tasks__add-error">
          Could not add the task: {visible(error)}
        </ErrorLine>
      )}
    </form>
  );
}

export function tasksTab(services: TasksServices): WidgetDefinition {
  function Body(props: WidgetBodyProps<TasksSummary>) {
    return <TasksTabBody {...props} services={services} />;
  }
  return defineWidget<TasksSummary>({
    id: "tasksTab",
    title: "Tasks",
    source: (projectId) => services.tasks.getState().sourceOf(projectId),
    isEmpty: () => false,
    emptyText: "",
    Body,
  });
}
