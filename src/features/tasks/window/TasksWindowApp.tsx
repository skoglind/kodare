import { useMemo, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { taskEntryOf, type ProjectTasks, type TasksStore } from "../store";
import { visible } from "../../../text/visible";
import { TaskBoard } from "../TaskBoard";
import { TaskView } from "../TaskView";
import { saveTaskEdit, taskEdits, taskIdsWithEdits } from "../taskEdits";
import { Announcer } from "../../../ui/announce";
import { Button } from "../../../ui/common/Button";
import type { ItemLinks } from "../../../ui/common/ItemLink";
import { SaveQuestion } from "../../../ui/common/SaveQuestion";
import { type TasksWindowStore } from "./tasksWindowState";
import { currentProject } from "../../../windows/secondaryWindow";
import {
  NothingToShow,
  ProjectSwitcher,
  useCloseKey,
  WindowHead,
  WindowMessage,
} from "../../../windows/WindowParts";
import { ErrorLine } from "../../../ui/common/loadStates";

interface TasksWindowAppProps {
  window: TasksWindowStore;
  tasks: TasksStore;
  copy(text: string): Promise<void>;
}

/** "2 in progress · 1 blocked · 5 todo"; "" when nothing is known yet. */
function countsText(p: ProjectTasks | undefined): string {
  if (p?.kind !== "ready" || p.summary.unavailable) return "";
  const { inProgress, blocked, inReview, todo } = p.summary.counts;
  const parts = [
    `${inProgress} in progress`,
    blocked > 0 ? `${blocked} blocked` : "",
    inReview > 0 ? `${inReview} in review` : "",
    `${todo} todo`,
  ].filter(Boolean);
  return parts.join(" · ");
}

export function TasksWindowApp({ window: win, tasks, copy }: TasksWindowAppProps) {
  const link = useStore(win, (s) => s.link);
  const projects = useStore(win, (s) => s.projects);
  const project = useStore(win, currentProject);
  const pinned = useStore(win, (s) => s.pinned);
  const active = useStore(win, (s) => s.active);
  const alwaysOnTop = useStore(win, (s) => s.alwaysOnTop);
  const byProject = useStore(tasks, (s) => s.byProject);
  const closeAsked = useStore(win, (s) => s.closeAsked);
  const unkept = useStore(win, (s) => s.unkept);
  const edits = useStore(taskEdits, (s) => s.edits);
  const { notify } = win.getState();
  // With its project: another project's task never shows.
  const [opened, setOpened] = useState<{ projectId: string; taskId: string } | null>(null);
  const shown =
    opened !== null && project !== null && opened.projectId === project.id ? opened : null;

  const projectId = project?.id ?? null;
  /** The tasks on the board, opened beside it; the window knows no decisions or commits. */
  const items = useMemo<ItemLinks>(() => {
    const entry = (name: string) =>
      projectId === null ? null : taskEntryOf(tasks.getState(), projectId, name);
    return {
      can: (name) => entry(name) !== null,
      title: (name) => entry(name)?.title ?? null,
      open: (taskId) => projectId !== null && setOpened({ projectId, taskId }),
      subscribe: tasks.subscribe,
    };
  }, [tasks, projectId]);

  /** The focus goes back to the task's card on the board. */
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

  useCloseKey(win);

  let body;
  if (link.kind !== "live" || project === null)
    body = <NothingToShow link={link} className="board__note" />;
  else
    body = (
      <div className="tasks-window__split">
        <TaskBoard
          key={project.id}
          projectId={project.id}
          projectName={project.name}
          tasks={tasks}
          opened={shown?.taskId ?? null}
          openTask={(taskId) => setOpened({ projectId: project.id, taskId })}
          notify={notify}
          copy={copy}
        />
        {shown && (
          <section className="tasks-window__task" aria-label="Opened task" onKeyDown={onPaneKey}>
            <div className="tasks-window__task-bar">
              <Button onClick={() => void win.getState().openTask(shown.taskId)}>
                Open in main window
              </Button>
              <Button
                kind="icon"
                aria-label="Close the task"
                title="Close (Esc)"
                onClick={closeTask}
              >
                ×
              </Button>
            </div>
            <TaskView
              key={shown.taskId}
              projectId={shown.projectId}
              taskId={shown.taskId}
              tasks={tasks}
              links={{
                notify,
                copy,
                items,
                openTask: (taskId) => setOpened({ projectId: shown.projectId, taskId }),
              }}
            />
          </section>
        )}
      </div>
    );

  return (
    <div className="inbox tasks-window">
      <WindowHead
        title="Tasks"
        follow={{ on: !pinned, set: (on) => win.getState().setPinned(!on) }}
        alwaysOnTop={{ on: alwaysOnTop, set: (on) => win.getState().setAlwaysOnTop(on) }}
        refresh={project ? () => tasks.getState().refresh(project.id) : undefined}
      >
        <ProjectSwitcher
          projects={projects}
          active={active}
          current={project?.id ?? null}
          choose={(id) => win.getState().choose(id)}
          summary={(id) => countsText(byProject[id])}
        />
      </WindowHead>
      <WindowMessage win={win} />
      <main className="tasks-window__body">{body}</main>
      {closeAsked && (
        <CloseQuestion
          win={win}
          tasks={tasks}
          held={unkept.flatMap((projectId) =>
            taskIdsWithEdits({ ...taskEdits.getState(), edits }, projectId).map((taskId) => ({
              projectId,
              taskId,
            })),
          )}
        />
      )}
      <Announcer />
    </div>
  );
}

/** A save that fails keeps the window open and says why. */
function CloseQuestion({
  win,
  tasks,
  held,
}: {
  win: TasksWindowStore;
  tasks: TasksStore;
  held: { projectId: string; taskId: string }[];
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const named = (h: { projectId: string; taskId: string }) => {
    const title = taskEntryOf(tasks.getState(), h.projectId, h.taskId)?.title;
    return title ? `${h.taskId} ${visible(title)}` : h.taskId;
  };
  const saveAll = async () => {
    setFailed(null);
    const problems: string[] = [];
    for (const { projectId, taskId } of held) {
      const result = await saveTaskEdit(tasks, taskEdits, projectId, taskId);
      if (typeof result === "object") problems.push(`${taskId}: ${result.failed}`);
    }
    if (problems.length === 0) win.getState().close();
    else setFailed(problems.join(" "));
  };
  return (
    <SaveQuestion
      title="Save the changes before closing the Tasks window?"
      items={held.map((h) => ({ key: `${h.projectId}\n${h.taskId}`, text: named(h) }))}
      itemsLabel="Unsaved tasks"
      onAnswer={(answer) => {
        if (answer === "save") return saveAll();
        if (answer === "cancel") win.getState().keepOpen();
        else {
          for (const { projectId, taskId } of held) taskEdits.getState().discard(projectId, taskId);
          win.getState().close();
        }
      }}
    >
      {failed !== null && <ErrorLine>{visible(failed)}</ErrorLine>}
    </SaveQuestion>
  );
}
