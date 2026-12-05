// The Tasks window (T-TASK-e; D-200, spec T-TASK-00 "The Tasks window"; built like the Decision Inbox window, D-165 /
// T-M7-06): one project's kanban board (TaskBoard.tsx), meant for a second screen beside the main window.
//
// The header names the project and switches among the main window's open projects (each with its counts); "Follow
// the active tab" makes the window follow the main window's project tab (the default), else it stays where it is. Its
// two window options: "Always on top" and "Open at start" (when it was open as Kodare closed). Ctrl+W closes it.
//
// A card opens its task in this window (TASK-000053, D-249), as the Decision Inbox shows a decision: the task document
// (TaskView, the same as the main window's) in a pane beside the board; × or Esc closes it and the focus goes back to
// the card. "Open in main window" opens it there as a Documents tab instead.
import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import type { ProjectTasks, TasksStore } from "../state/tasks";
import { visible } from "../widgets/git/visible";
import { TaskBoard } from "../widgets/tasks/TaskBoard";
import { TaskView } from "../ui/documents/task/TaskView";
import { commandKey } from "../ui/platform";
import { currentProject, type TasksWindowStore } from "./tasksWindowState";

export interface TasksWindowAppProps {
  window: TasksWindowStore;
  tasks: TasksStore;
}

/** "2 in progress · 1 blocked · 5 to do" for a project's summary; "" when nothing is known yet. */
export function countsText(p: ProjectTasks | undefined): string {
  if (p?.kind !== "ready" || p.summary.unavailable) return "";
  const { inProgress, blocked, inReview, todo } = p.summary.counts;
  const parts = [
    `${inProgress} in progress`,
    blocked > 0 ? `${blocked} blocked` : "",
    inReview > 0 ? `${inReview} in review` : "",
    `${todo} to do`,
  ].filter(Boolean);
  return parts.join(" · ");
}

export function TasksWindowApp({ window: win, tasks }: TasksWindowAppProps) {
  const link = useStore(win, (s) => s.link);
  const projects = useStore(win, (s) => s.projects);
  const project = useStore(win, currentProject);
  const pinned = useStore(win, (s) => s.pinned);
  const active = useStore(win, (s) => s.active);
  const alwaysOnTop = useStore(win, (s) => s.alwaysOnTop);
  const reopenAtStart = useStore(win, (s) => s.reopenAtStart);
  const optionsError = useStore(win, (s) => s.optionsError);
  const openError = useStore(win, (s) => s.openError);
  const byProject = useStore(tasks, (s) => s.byProject);
  const [notice, setNotice] = useState<string | null>(null);
  // The task shown beside the board, with its project (another project's task never shows).
  const [opened, setOpened] = useState<{ projectId: string; taskId: string } | null>(null);
  const switcherId = useId();
  const shown =
    opened !== null && project !== null && opened.projectId === project.id ? opened : null;

  /** Closes the task pane; the focus goes back to its card on the board. */
  const closeTask = () => {
    const id = shown?.taskId;
    setOpened(null);
    if (id)
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`[data-task-card="${CSS.escape(id)}"]`)?.focus(),
      );
  };
  const onPaneKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    closeTask();
  };

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Ctrl+W closes the window wherever the focus is.
  useEffect(() => {
    const on = (e: globalThis.KeyboardEvent) => {
      // Cmd+W on macOS (TASK-000122).
      if (commandKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        win.getState().close();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [win]);

  let body;
  if (link.kind === "failed")
    body = (
      <div className="board__note" role="alert">
        <p>This window lost its connection to Kodare ({visible(link.message)}).</p>
        <p>Close it and open it again from the Tasks widget.</p>
      </div>
    );
  else if (link.kind === "connecting")
    body = (
      <div className="board__note" role="status">
        <p>Connecting to Kodare…</p>
      </div>
    );
  else if (project === null)
    body = (
      <div className="board__note" role="status">
        <p className="board__note-title">No project open</p>
        <p>Open a project in Kodare&apos;s main window; this window then shows its tasks.</p>
      </div>
    );
  else
    body = (
      <div className="tasks-window__split">
        <TaskBoard
          key={project.id}
          projectId={project.id}
          projectName={project.name}
          tasks={tasks}
          openTask={(taskId) => setOpened({ projectId: project.id, taskId })}
          notify={setNotice}
        />
        {shown && (
          <section className="tasks-window__task" aria-label="Opened task" onKeyDown={onPaneKey}>
            <div className="tasks-window__task-bar">
              <button
                type="button"
                className="tasks-window__refresh"
                title="Open this task as a Documents tab in Kodare's main window"
                onClick={() => void win.getState().openTask(shown.taskId)}
              >
                Open in main window
              </button>
              <button
                type="button"
                className="tasks-window__close"
                aria-label="Close the task"
                title="Close the task (Esc)"
                onClick={closeTask}
              >
                ×
              </button>
            </div>
            <TaskView
              key={shown.taskId}
              projectId={shown.projectId}
              taskId={shown.taskId}
              tasks={tasks}
              links={{ notify: setNotice }}
            />
          </section>
        )}
      </div>
    );

  const message =
    optionsError !== null
      ? `Could not change the window option: ${visible(optionsError)}`
      : (openError ?? notice);
  return (
    <div className="inbox tasks-window">
      <header className="inbox__bar">
        <div className="inbox__where">
          <h1 className="inbox__title">Tasks</h1>
          {projects.length > 0 && (
            <>
              <label className="inbox__label" htmlFor={switcherId}>
                Project
              </label>
              <select
                id={switcherId}
                className="inbox__select"
                value={project?.id ?? ""}
                onChange={(e) => win.getState().choose(e.target.value)}
                title="The open projects in Kodare"
              >
                {projects.map((p) => {
                  const counts = countsText(byProject[p.id]);
                  return (
                    <option key={p.id} value={p.id}>
                      {visible(p.name)}
                      {p.id === active ? " (active tab)" : ""}
                      {counts ? ` — ${counts}` : ""}
                    </option>
                  );
                })}
              </select>
              {project && (
                <span className="inbox__waiting" role="status">
                  {countsText(byProject[project.id])}
                </span>
              )}
            </>
          )}
        </div>
        <div className="inbox__options" role="group" aria-label="Window options">
          <button
            type="button"
            className="tasks-window__refresh"
            disabled={project === null}
            title="Read the tasks/ folder again"
            onClick={() => project && tasks.getState().refresh(project.id)}
          >
            ⟳ Refresh
          </button>
          <label
            className="inbox__option"
            title="Show the project of Kodare's active project tab, and switch when the tab changes"
          >
            <input
              type="checkbox"
              checked={!pinned}
              onChange={(e) => win.getState().setPinned(!e.target.checked)}
            />
            Follow the active tab
          </label>
          <label className="inbox__option" title="Keep this window above other windows">
            <input
              type="checkbox"
              checked={alwaysOnTop}
              onChange={(e) => void win.getState().setOptions({ alwaysOnTop: e.target.checked })}
            />
            Always on top
          </label>
          <label
            className="inbox__option"
            title="Open this window again when Kodare starts, if it was open when Kodare closed"
          >
            <input
              type="checkbox"
              checked={reopenAtStart}
              onChange={(e) => void win.getState().setOptions({ reopenAtStart: e.target.checked })}
            />
            Open at start
          </label>
        </div>
      </header>
      {message !== null && (
        <p className="inbox__notice selectable" role="alert">
          {visible(message)}
        </p>
      )}
      <main className="tasks-window__body">{body}</main>
    </div>
  );
}
