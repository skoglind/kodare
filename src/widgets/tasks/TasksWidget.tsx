// The Tasks widget on the Explorer side (T-TASK-d; D-200, spec T-TASK-00 "Workspace widget"): the project's own
// tasks (its AI workspace's `tasks/`) at a glance — what is In Progress, Blocked and In Review, and the next three in
// the backlog. A row opens the task (Enter or a click); "Open Tasks window" opens the board (T-TASK-e). The rows are
// one tab stop with roving focus (Up/Down, Home/End). A row's context menu (right click, the Menu key or Shift+F10)
// opens the task or deletes it after a confirmation (TASK-000050). Shown only while the AI workspace has a `tasks/` folder (the
// Workspace panel and the left panel's tabs check `tasksAvailable`); the full list is the Tasks tab (TasksTab.tsx).
// All task text is untrusted: text nodes only, with invisible / direction characters made visible.
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import type { TaskEntry, TasksSummary } from "../../ipc/types";
import { groupTasks, type TasksStore } from "../../state/tasks";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { selectableRow } from "../../ui/selection";
import { visible } from "../git/visible";
import { THEN_REFRESH } from "../states";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { DeleteTaskDialog } from "./DeleteTaskDialog";
import { TaskRowContent } from "./TaskRow";
import { useTaskRows } from "./useTaskRows";

export interface TasksWidgetServices {
  tasks: TasksStore;
  /** The project's name, for the empty text. */
  projectName(projectId: string): string;
  /** Opens a task (the `task:` document, T-TASK-e; until then the task's file). The one opener of the widget, the
   * tab and the board. */
  openTask(projectId: string, taskId: string): void;
  /** The Tasks window with the kanban board (T-TASK-e); without it no button. */
  openWindow?(projectId: string): void;
  /** Reports a failed change (reorder, status, quick-add). */
  notify?(text: string): void;
}

/** How many backlog tasks the widget lists ("next up"). */
export const NEXT_SHOWN = 3;

/** The project's `tasks/` folder cannot be read, or listing it failed: why, and what to do. */
export function TasksUnavailable({ summary }: { summary: TasksSummary }) {
  const why = summary.unavailable!;
  if (why.reason === "unreadable")
    return (
      <p className="widget__note widget__note--error" role="alert">
        Kodare cannot read the <code>tasks/</code> folder
        {why.detail ? `: ${visible(why.detail)}` : ""}. Check that the folder can be read,{" "}
        {THEN_REFRESH}.
      </p>
    );
  return (
    <p className="widget__note">
      {why.reason === "noFolder"
        ? "The AI workspace has no tasks/ folder yet: Claude Code creates it with its first task (kodare-task new)."
        : `Tasks need this project's AI workspace, which is not ready${why.detail ? ` (${visible(why.detail)})` : ""}. Set it up in Settings › Project.`}
    </p>
  );
}

/** The "not updating by itself" line while the channel could not be set up. */
export function LiveNote({ tasks }: { tasks: TasksStore }) {
  const live = useStore(tasks, (s) => s.live);
  if (live.kind !== "failed") return null;
  return (
    <p className="widget__note widget__note--stale" role="status">
      Not updating by itself ({visible(live.message)}). Refresh (⟳) to see changes.
    </p>
  );
}

function TasksWidgetBody({
  projectId,
  data,
  services,
}: WidgetBodyProps<TasksSummary> & { services: TasksWidgetServices }) {
  const groups = groupTasks(data.unavailable ? [] : data.entries);
  const next = groups.todo.slice(0, NEXT_SHOWN);
  const sections: [string, TaskEntry[], string][] = [
    ["In Progress", groups.inProgress, "in-progress"],
    ["Blocked", groups.blocked, "blocked"],
    ["In Review", groups.inReview, "in-review"],
    ["Next up", next, "todo"],
  ];
  const order = sections.flatMap(([, list]) => list.map((e) => e.id));
  const rows = useTaskRows(projectId, order);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    entry: TaskEntry;
    keyboard: boolean;
  } | null>(null);
  const [deleting, setDeleting] = useState<TaskEntry | null>(null);
  /** A row to focus after the next render (back from the menu or a cancelled deletion). */
  const refocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = refocus.current;
    if (id === null) return;
    refocus.current = null;
    rows.rowOf(id)?.focus();
  });

  if (data.unavailable) return <TasksUnavailable summary={data} />;

  const open = (id: string) => {
    rows.setCurrent(id);
    services.openTask(projectId, id);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    rows.navigate(e);
  };
  const openMenu = (entry: TaskEntry, x: number, y: number, keyboard: boolean) => {
    rows.setCurrent(entry.id);
    setMenu({ x, y, entry, keyboard });
  };
  const menuItems = (entry: TaskEntry): MenuItem[] => [
    { label: "Open", onSelect: () => open(entry.id) },
    {
      label: "Delete…",
      onSelect: () => {
        // The menu (closed first) asked for its row back: the card takes the focus instead.
        refocus.current = null;
        setDeleting(entry);
      },
    },
  ];
  const row = (entry: TaskEntry, tone: string) => (
    <li key={entry.id}>
      <button
        type="button"
        ref={rows.rowRef(entry.id)}
        className={`tasks__row tasks__row--${tone}`}
        tabIndex={entry.id === rows.focusId ? 0 : -1}
        data-task-row={entry.id}
        title={`${entry.id} — open the task`}
        onFocus={() => rows.setCurrent(entry.id)}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            openMenu(entry, r.left + 8, r.bottom, true);
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(entry, e.clientX, e.clientY, false);
        }}
        {...selectableRow(() => open(entry.id))}
      >
        <TaskRowContent entry={entry} compact />
      </button>
    </li>
  );

  const { counts } = data;
  const more = groups.todo.length - next.length;
  const nothing = order.length === 0;
  return (
    <div className="tasks tasks--widget">
      <LiveNote tasks={services.tasks} />
      <div className="tasks__lists" onKeyDown={onKeyDown}>
        {nothing ? (
          <p className="widget__note tasks__none">
            Nothing in progress and the backlog is empty in{" "}
            {visible(services.projectName(projectId))}.
            {data.entries.length === 0 &&
              " Claude Code adds tasks with kodare-task new; you can add them in the Tasks tab."}
          </p>
        ) : (
          sections.map(([title, list, tone]) =>
            list.length === 0 ? null : (
              <section key={tone} className="tasks__group" aria-label={title}>
                <h3 className="tasks__heading">
                  {title}
                  {tone === "todo" && more > 0 && (
                    <span className="tasks__more"> (+{more} in the backlog)</span>
                  )}
                </h3>
                <ul className="tasks__list">{list.map((e) => row(e, tone))}</ul>
              </section>
            ),
          )
        )}
      </div>
      {counts.invalid > 0 && (
        <p className="tasks__invalid" role="note">
          {counts.invalid} invalid task {counts.invalid === 1 ? "file" : "files"} — see the Tasks
          tab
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

/** The Tasks widget over the tasks store's per-project sources. */
export function tasksWidget(services: TasksWidgetServices): WidgetDefinition {
  function Body(props: WidgetBodyProps<TasksSummary>) {
    return <TasksWidgetBody {...props} services={services} />;
  }
  return defineWidget<TasksSummary>({
    id: "tasks",
    title: "Tasks",
    source: (projectId) => services.tasks.getState().sourceOf(projectId),
    // The tasks in progress; none at 0 or while the folder is unavailable (as the tab's badge).
    count: (d) => (d.unavailable || d.counts.inProgress === 0 ? null : d.counts.inProgress),
    isEmpty: () => false,
    emptyText: "",
    Body,
  });
}
