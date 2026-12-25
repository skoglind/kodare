import type { OtherUnsaved } from "../state/closeFlow";
import type { FormDraft, FormWindow, InboxDraft, MainWindowEvent, TaskEditRef } from "../ipc/types";
import type { UnsentDraft } from "../features/decisions";
import type { NoticeLevel } from "../state/notices";

interface WindowsLinkServices {
  listen(onEvent: (event: MainWindowEvent) => void): Promise<void>;
  openFile(projectId: string, path: string, line: number | null): void;
  openDecision(projectId: string, decisionId: string): void;
  showProject?(projectId: string): void;
  openTask?(projectId: string, taskId: string): void;
  /** `items`: the answers and task changes its page held last. */
  formsLeft?(window: FormWindow, left: readonly FormDraft[], items: readonly HeldItem[]): void;
}

interface HeldItem {
  projectId: string;
  id: string;
}

export interface WindowsLink {
  start(): Promise<void>;
  drafts(projectId: string): readonly InboxDraft[];
  taskEdits(projectId: string): readonly TaskEditRef[];
}

export function createWindowsLink(services: WindowsLinkServices): WindowsLink {
  let drafts: readonly InboxDraft[] = [];
  let taskEdits: readonly TaskEditRef[] = [];
  let started: Promise<void> | null = null;
  return {
    start() {
      started ??= services
        .listen((event) => {
          if (event.kind === "drafts") drafts = event.drafts;
          else if (event.kind === "taskEdits") taskEdits = event.edits;
          else if (event.kind === "formsLeft")
            services.formsLeft?.(
              event.window,
              event.drafts,
              event.window === "tasks"
                ? taskEdits.map((e) => ({ projectId: e.projectId, id: e.taskId }))
                : drafts.map((d) => ({ projectId: d.projectId, id: d.decisionId })),
            );
          else if (event.kind === "openFile")
            services.openFile(event.projectId, event.path, event.line);
          else if (event.kind === "openDecision")
            services.openDecision(event.projectId, event.decisionId);
          else if (event.kind === "showProject") services.showProject?.(event.projectId);
          else if (event.kind === "openTask") services.openTask?.(event.projectId, event.taskId);
        })
        // Without the channel nothing is listed; the Decision Inbox window still asks before it closes
        // itself.
        .catch(() => undefined);
      return started;
    },
    drafts: (projectId) => drafts.filter((d) => d.projectId === projectId),
    taskEdits: (projectId) => taskEdits.filter((e) => e.projectId === projectId),
  };
}

const WINDOW_NAME: Record<FormWindow, string> = {
  decisions: "The Decision Inbox window",
  tasks: "The Tasks window",
};

/**
 * The page of `window` is gone, and its drafts are this window's now. When it did not close by
 * itself, what is lost is said.
 */
export async function takeForms(
  deps: {
    /** As the project's draft keeper; undefined: the project is closed. */
    offer(projectId: string, keys: readonly string[]): Promise<string[] | null | undefined>;
    notify(text: string, level?: NoticeLevel): void;
  },
  window: FormWindow,
  left: readonly FormDraft[],
  items: readonly HeldItem[],
): Promise<void> {
  const lost: string[] = [];
  let back = false;
  for (const { projectId, key, settled } of left) {
    const found = await deps.offer(projectId, [key]);
    // Not read: that has been said, and whether it is lost is not known.
    if (settled || !found) continue;
    if (found.includes(key)) back = true;
    else {
      const ids = items.filter((i) => i.projectId === projectId).map((i) => i.id);
      lost.push(...(ids.length > 0 ? ids : ["a comment"]));
    }
  }
  const stopped = `${WINDOW_NAME[window]} stopped.`;
  if (back)
    deps.notify(`${stopped} The last seconds of what was written there may be lost.`, "warning");
  if (lost.length > 0)
    deps.notify(`${stopped} What was half-written there is lost: ${lost.join(", ")}`, "error");
}

interface UnsentAnswerServices {
  here: readonly UnsentDraft[];
  there: readonly InboxDraft[];
  title(decisionId: string): string | null;
  showHere(decisionId: string): void;
  showThere(decisionId: string): void;
  notify(text: string): void;
}

/**
 * An answer is saved only after its own confirmation, so "Save all" stops the close and shows it.
 */
export function unsentAnswerItems(s: UnsentAnswerServices): OtherUnsaved[] {
  const name = (decisionId: string, title: string | null) =>
    title ? `${decisionId} · ${title}` : decisionId;
  const cannotSave = (decisionId: string, where: string) => async () => {
    s.notify(
      `Your answer to ${decisionId} ${where} is not saved. Save it, or close again and choose Discard.`,
    );
    return false;
  };
  return [
    ...s.here.map((d) => ({
      id: `decision-answer:${d.decisionId}`,
      title: `${d.mode === "correct" ? "Correction of" : "Answer to"} ${name(d.decisionId, s.title(d.decisionId))} (not saved)`,
      save: cannotSave(d.decisionId, "in its decision tab"),
      show: () => s.showHere(d.decisionId),
      form: true,
    })),
    ...s.there.map((d) => ({
      id: `inbox-answer:${d.decisionId}`,
      title: `Answer to ${name(d.decisionId, d.title || s.title(d.decisionId))} (not saved, Decision Inbox window)`,
      save: cannotSave(d.decisionId, "in the Decision Inbox window"),
      show: () => s.showThere(d.decisionId),
      window: "decisions" as const,
    })),
  ];
}

interface TaskWindowEditServices {
  there: readonly TaskEditRef[];
  name(taskId: string): string;
  show(): void;
  notify(text: string): void;
}

/** Saved only in the Tasks window, so "Save all" stops the close and shows it. */
export function taskWindowEditItems(s: TaskWindowEditServices): OtherUnsaved[] {
  return s.there.map((e) => ({
    id: `tasks-window-edits:${e.taskId}`,
    title: `${s.name(e.taskId)} (task, not saved, Tasks window)`,
    save: async () => {
      s.notify(
        `Save the edits of ${e.taskId} in the Tasks window, or close again and choose Discard.`,
      );
      return false;
    },
    show: s.show,
    window: "tasks" as const,
  }));
}
