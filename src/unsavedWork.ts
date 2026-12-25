import { taskWindowEditItems, unsentAnswerItems, type WindowsLink } from "./windows/mainLink";
import type { Ipc } from "./ipc/commands";
import type { OtherUnsaved } from "./state/closeFlow";
import { entryOf, type DecisionsStore } from "./state/decisions";
import { commentedLine } from "./state/diffComment";
import {
  commitView,
  decisionViewOf,
  gitDiffView,
  isViewId,
  taskOf,
  taskViewOf,
  viewTitle,
  type ViewId,
} from "./state/documents";
import { formTextsOf } from "./state/formTexts";
import { exactPath } from "./state/wirePath";
import {
  taskEntryOf,
  type TasksStore,
  saveTaskEdit,
  taskEdits,
  taskIdsWithEdits,
} from "./features/tasks";
import { unsentDrafts, type DraftsStore } from "./features/decisions";
import { picturePathOf } from "./features/pictures";
import { fieldDraftsOf, requestSettingsTab } from "./ui/settings/fieldDrafts";

interface UnsavedWorkDeps {
  ipc: Pick<Ipc, "inboxOpen" | "tasksWindowOpen">;
  decisions: DecisionsStore;
  answers: DraftsStore;
  tasks: TasksStore;
  windowsLink: Pick<WindowsLink, "drafts" | "taskEdits">;
  show(projectId: string, view: ViewId): void;
  openFile(projectId: string, path: string): void;
  /** Where a new task's title is written. */
  showTasks(projectId: string): void;
  notify(text: string): void;
}

export function createUnsavedWork(deps: UnsavedWorkDeps) {
  const { ipc, decisions, tasks, windowsLink, show, notify } = deps;
  const taskTitle = (projectId: string, taskId: string) => {
    const title = taskEntryOf(tasks.getState(), projectId, taskId)?.title;
    return title ? `${taskId} · ${title}` : taskId;
  };
  const saveTaskEdits = async (projectId: string, taskId: string): Promise<boolean> => {
    const result = await saveTaskEdit(tasks, taskEdits, projectId, taskId);
    if (typeof result === "string") return true;
    notify(`${taskTitle(projectId, taskId)} was not saved: ${result.failed}`);
    return false;
  };
  /** Null: no text of the user's, or of a kind that is not known. */
  const begunText = (
    projectId: string,
    box: string,
  ): { title: string; show: () => void } | null => {
    const at = (title: string, view: ViewId) => ({ title, show: () => show(projectId, view) });
    if (box === "new-task")
      return { title: "Title of a new task", show: () => deps.showTasks(projectId) };
    const picture = picturePathOf(box);
    if (picture !== null)
      return {
        title: `Comment on ${exactPath(picture)}`,
        show: () => deps.openFile(projectId, picture),
      };
    const line = commentedLine(box);
    if (line)
      return at(
        `Comment on ${line.lines} of ${exactPath(line.path)}`,
        line.commit === null ? gitDiffView(line.path) : commitView(line.commit),
      );
    const [of = "", what, ...more] = box.split("\n");
    if (of.startsWith("comment:")) {
      const taskId = of.slice("comment:".length);
      return at(`Comment on ${taskTitle(projectId, taskId)}`, taskViewOf(taskId));
    }
    const view = of.slice("view:".length);
    if (!of.startsWith("view:") || !isViewId(view) || more.at(-1) === "sent") return null;
    const taskId = taskOf(view);
    if (taskId === null) return at(`Comment on ${viewTitle(view)}`, view);
    const title = taskTitle(projectId, taskId);
    return at(what === "block" ? `Why ${title} is blocked` : `What is left of ${title}`, view);
  };
  const begunTexts = (projectId: string): OtherUnsaved[] =>
    Object.entries(formTextsOf(projectId)).flatMap(([box, text]) => {
      const begun = text.trim() === "" ? null : begunText(projectId, box);
      if (!begun) return [];
      return {
        id: `text:${box}`,
        title: `${begun.title} (not sent)`,
        save: async () => {
          notify(`${begun.title}: send or clear it, or close again and choose Discard.`);
          return false;
        },
        show: begun.show,
        form: true,
      };
    });
  const itemsOf = (projectId: string): OtherUnsaved[] => [
    ...taskIdsWithEdits(taskEdits.getState(), projectId).map((taskId) => ({
      id: `task-edits:${taskId}`,
      title: `${taskTitle(projectId, taskId)} (task)`,
      save: () => saveTaskEdits(projectId, taskId),
      show: () => show(projectId, taskViewOf(taskId)),
      form: true,
    })),
    ...taskWindowEditItems({
      there: windowsLink.taskEdits(projectId),
      name: (taskId) => taskTitle(projectId, taskId),
      show: () => void ipc.tasksWindowOpen(projectId).catch(() => undefined),
      notify,
    }),
    ...unsentAnswerItems({
      here: unsentDrafts(deps.answers.getState().drafts).filter((d) => d.projectId === projectId),
      there: windowsLink.drafts(projectId),
      title: (decisionId) => entryOf(decisions.getState(), projectId, decisionId)?.title ?? null,
      showHere: (decisionId) => show(projectId, decisionViewOf(decisionId)),
      showThere: (decisionId) => void ipc.inboxOpen(projectId, decisionId).catch(() => undefined),
      notify,
    }),
    ...fieldDraftsOf(projectId).map(([key, d]) => ({
      id: `settings-field:${key}`,
      title: `${d.label} (${d.tab === "usage-rules" ? "Usage rules" : "Settings"}, not saved)`,
      save: () => d.commit(),
      show: () => {
        show(projectId, d.tab === "usage-rules" ? "usage-rules" : "settings");
        if (d.tab !== "usage-rules") requestSettingsTab(projectId, d.tab);
        setTimeout(() => d.focus(), 0);
      },
    })),
    ...begunTexts(projectId),
  ];
  return { itemsOf, saveTaskEdits };
}
