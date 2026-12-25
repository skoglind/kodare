// The window has its own stores over the same backend as the main window. Decisions with an unsent
// answer are reported to the backend on every change, for the close questions.
import type { Ipc } from "../../../ipc/commands";
import type { InboxDraft } from "../../../ipc/types";
import { createDecisionsStore, summaryOf, type DecisionsStore } from "../../../state/decisions";
import { untoldElsewhere } from "../answerTelling";
import { createDecisionDrafts, unsentDrafts } from "../drafts";
import type { DecisionAnswering } from "../DecisionView";
import { trackProjects } from "../../../windows/secondaryWindow";
import { createWindowForms } from "../../../windows/windowForms";
import { createInboxState, type InboxStore } from "./inboxState";

/** Only commands its capability grants (capabilities/decisions-window.json). */
type InboxIpc = Pick<
  Ipc,
  | "decisionsListen"
  | "decisionsList"
  | "decisionShow"
  | "decisionsArchived"
  | "decisionAnswer"
  | "inboxListen"
  | "inboxOptionsSet"
  | "inboxClose"
  | "sideWindowCloseHeard"
  | "sideWindowForms"
  | "sideWindowKept"
  | "draftsWrite"
  | "draftsDelete"
  | "inboxDrafts"
  | "inboxOpenFile"
  | "clipboardWrite"
>;

export interface InboxApp {
  inbox: InboxStore;
  decisions: DecisionsStore;
  answering: DecisionAnswering;
  copy(text: string): Promise<void>;
}

export function bootstrapInbox(ipc: InboxIpc): InboxApp {
  const decisions = createDecisionsStore({
    listen: (onUpdate) => ipc.decisionsListen(onUpdate),
    list: (id, fresh) => ipc.decisionsList(id, fresh),
    show: (id, decisionId) => ipc.decisionShow(id, decisionId),
    archived: (id) => ipc.decisionsArchived(id),
  });
  const answering: DecisionAnswering = {
    telling: untoldElsewhere(),
    drafts: createDecisionDrafts({
      answer: (id, decisionId, form, expected) =>
        ipc.decisionAnswer(id, decisionId, form, expected),
    }),
  };
  const forms = createWindowForms({
    ipc,
    kinds: { answers: answering.drafts },
    notify: (text) => inbox.getState().notify(text),
  });
  const inbox: InboxStore = createInboxState({
    listen: (onChange) =>
      ipc.inboxListen((snapshot) => {
        onChange(snapshot);
        forms.follow(snapshot);
      }),
    setAlwaysOnTop: (on) => ipc.inboxOptionsSet(on),
    close: () => ipc.inboxClose(),
    closeHeard: () => ipc.sideWindowCloseHeard(),
    settle: () => forms.settle(),
    openFile: (projectId, path, line) => ipc.inboxOpenFile(projectId, path, line),
  });

  // The switcher shows every open project's waiting counts.
  trackProjects(
    inbox,
    (id) => {
      decisions.getState().track(id);
      forms.open(id);
    },
    (id) => {
      forms.close(id);
      decisions.getState().forget(id);
      // Its unsent answers go with it (they could no longer be saved here).
      const drafts = answering.drafts.getState();
      for (const d of unsentDrafts(drafts.drafts))
        if (d.projectId === id) drafts.discard(d.projectId, d.decisionId);
    },
  );

  // For the close questions; sent when the list changes.
  let reported = "[]";
  answering.drafts.subscribe((s, prev) => {
    if (s.drafts === prev.drafts) return;
    const list: InboxDraft[] = unsentDrafts(s.drafts).map((d) => ({
      projectId: d.projectId,
      decisionId: d.decisionId,
      title:
        summaryOf(decisions.getState(), d.projectId)?.entries.find((e) => e.id === d.decisionId)
          ?.title ?? "",
    }));
    const key = JSON.stringify(list);
    if (key === reported) return;
    const before = reported;
    reported = key;
    // Not told: the next change tells it, also when it is the same list again.
    ipc.inboxDrafts(list).catch(() => {
      if (reported === key) reported = before;
    });
  });

  void decisions.getState().start();
  void inbox.getState().start();
  const copy = (text: string) => ipc.clipboardWrite("clipboard", text);
  return { inbox, decisions, answering, copy };
}
