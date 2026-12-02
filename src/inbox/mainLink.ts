// The main window's side of the Decision Inbox window (T-M7-07, D-188): what the Inbox window holds unsent — named
// in Kodare's close question with the main window's own unsent answers — and the project files its decisions link
// to, opened here in Documents (the Inbox window reads no file). Both arrive over one channel (`inbox_main_listen`),
// which also carries the Tasks window's "open this task" (T-TASK-e), the clicked desktop notifications and the Inbox
// window's auto mode chip (Settings › Project › Decisions, T-INV-48).
import type { OtherUnsaved } from "../state/closeFlow";
import type { InboxDraft, InboxMainEvent } from "../ipc/types";
import type { UnsentDraft } from "../ui/documents/decision/drafts";

export interface InboxLinkServices {
  listen(onEvent: (event: InboxMainEvent) => void): Promise<void>;
  /** Opens a project file in Documents (the project active), at `line` when given. */
  openFile(projectId: string, path: string, line: number | null): void;
  /** Opens a decision (its desktop notification was clicked, D-187). */
  openDecision(projectId: string, decisionId: string): void;
  /** Makes a project the active one (a clicked "Claude Code is asking you" notification, T-INV-19). */
  showProject?(projectId: string): void;
  /** Opens a task as its document (a card of the Tasks window, T-TASK-e). */
  openTask?(projectId: string, taskId: string): void;
  /** Opens Settings › Project › Decisions (the Inbox window's auto mode chip, T-INV-48). */
  openSettings?(projectId: string): void;
}

export interface InboxLink {
  /** Subscribes (once); the Inbox window's unsent answers arrive at once. */
  start(): Promise<void>;
  /** The Inbox window's unsent answers of a project. */
  drafts(projectId: string): readonly InboxDraft[];
}

export function createInboxLink(services: InboxLinkServices): InboxLink {
  let drafts: readonly InboxDraft[] = [];
  let started: Promise<void> | null = null;
  return {
    start() {
      started ??= Promise.resolve()
        .then(() =>
          services.listen((event) => {
            if (event.kind === "drafts") drafts = event.drafts;
            else if (event.kind === "openFile")
              services.openFile(event.projectId, event.path, event.line);
            else if (event.kind === "openDecision")
              services.openDecision(event.projectId, event.decisionId);
            else if (event.kind === "showProject") services.showProject?.(event.projectId);
            else if (event.kind === "openTask") services.openTask?.(event.projectId, event.taskId);
            else if (event.kind === "openSettings") services.openSettings?.(event.projectId);
          }),
        )
        // Without the channel nothing is listed (the Inbox window still asks before it closes itself).
        .catch(() => undefined);
      return started;
    },
    drafts: (projectId) => drafts.filter((d) => d.projectId === projectId),
  };
}

export interface UnsentAnswerServices {
  /** The main window's own unsent answers of the project (its decision tabs). */
  here: readonly UnsentDraft[];
  /** The Inbox window's. */
  there: readonly InboxDraft[];
  /** A decision's title, when known. */
  title(decisionId: string): string | null;
  /** Shows a decision tab of the main window. */
  showHere(decisionId: string): void;
  /** Shows the decision in the Inbox window. */
  showThere(decisionId: string): void;
  notify(text: string): void;
}

/** Unsent answers as close-question items (with the unsaved documents): an answer is saved only after its own
 * confirmation, so "Save all" stops the close and shows it; Discard drops it. */
export function unsentAnswerItems(s: UnsentAnswerServices): OtherUnsaved[] {
  const name = (decisionId: string, title: string | null) =>
    title ? `${decisionId} — ${title}` : decisionId;
  const cannotSave = (decisionId: string, where: string) => async () => {
    s.notify(
      `Review and save the answer to ${decisionId} ${where}, or close again and choose Discard.`,
    );
    return false;
  };
  return [
    ...s.here.map((d) => ({
      id: `decision-answer:${d.decisionId}`,
      title: `${d.mode === "correct" ? "Correction of" : "Answer to"} ${name(d.decisionId, s.title(d.decisionId))} (not saved)`,
      save: cannotSave(d.decisionId, "in its decision tab"),
      show: () => s.showHere(d.decisionId),
    })),
    ...s.there.map((d) => ({
      id: `inbox-answer:${d.decisionId}`,
      title: `Answer to ${name(d.decisionId, d.title || s.title(d.decisionId))} (not saved, Decision Inbox window)`,
      save: cannotSave(d.decisionId, "in the Decision Inbox window"),
      show: () => s.showThere(d.decisionId),
    })),
  ];
}
