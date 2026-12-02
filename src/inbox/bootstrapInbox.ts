// The Decision Inbox window's composition root (T-M7-06): its own stores over the same backend as the main window —
// the decisions store (its own channel, `decisions_listen` per webview), the answer form's drafts and auto mode's
// countdowns (T-M7-04: one of each per page), and the window state (`inbox_listen`). Every open project of the main
// window is tracked, for the switcher's waiting counts; a closed one is forgotten.
//
// Both windows keep their own countdowns; the backend writes one answer however many ask, and refuses a proposal the
// user paused in either window (the pause is kept in Kodare's config and read back on focus).
//
// Unsent answers (T-M7-07): the decisions holding a draft not saved are reported to the backend on every change, so
// closing this window — or Kodare, whose close question names them — asks first. A closed project's drafts go.
import type { Ipc } from "../ipc/commands";
import type { InboxDraft } from "../ipc/types";
import { createDecisionsStore, summaryOf, type DecisionsStore } from "../state/decisions";
import { createDecisionAuto, type DecisionAutoStore } from "../state/decisionAuto";
import { createDecisionDrafts, unsentDrafts } from "../ui/documents/decision/drafts";
import type { DecisionAnswering } from "../ui/documents/decision/DecisionView";
import { createInboxState, type InboxStore } from "./inboxState";

/** What the Inbox window calls: only commands its capability grants (capabilities/decisions-window.json). */
export type InboxIpc = Pick<
  Ipc,
  | "decisionsListen"
  | "decisionsList"
  | "decisionShow"
  | "decisionsArchived"
  | "decisionAnswer"
  | "decisionCommitProposal"
  | "decisionAutoStatus"
  | "decisionProposalPause"
  | "decisionProposalsPaused"
  | "inboxListen"
  | "inboxOptionsSet"
  | "inboxClose"
  | "inboxDrafts"
  | "inboxOpenFile"
  | "inboxOpenSettings"
>;

export interface InboxApp {
  inbox: InboxStore;
  decisions: DecisionsStore;
  auto: DecisionAutoStore;
  answering: DecisionAnswering;
}

export function bootstrapInbox(ipc: InboxIpc): InboxApp {
  const decisions = createDecisionsStore({
    listen: (onUpdate) => ipc.decisionsListen(onUpdate),
    list: (id, fresh) => ipc.decisionsList(id, fresh),
    show: (id, decisionId) => ipc.decisionShow(id, decisionId),
    archived: (id) => ipc.decisionsArchived(id),
  });
  const auto = createDecisionAuto(decisions, {
    status: (id) => ipc.decisionAutoStatus(id),
    // The level is set in the main window's Settings only.
    set: () => Promise.reject(new Error("the auto level is set in Kodare's Settings › Project")),
    commit: (id, decisionId, sha) => ipc.decisionCommitProposal(id, decisionId, sha),
    pause: (id, decisionId, sha) => ipc.decisionProposalPause(id, decisionId, sha),
    paused: (id) => ipc.decisionProposalsPaused(id),
  });
  const answering: DecisionAnswering = {
    drafts: createDecisionDrafts({
      answer: (id, decisionId, form, expected) =>
        ipc.decisionAnswer(id, decisionId, form, expected),
    }),
    auto,
  };
  const inbox = createInboxState({
    listen: (onChange) => ipc.inboxListen(onChange),
    setOptions: (alwaysOnTop, reopen) => ipc.inboxOptionsSet(alwaysOnTop, reopen),
    close: () => ipc.inboxClose(),
    drafts: (list) => ipc.inboxDrafts(list),
    openFile: (projectId, path, line) => ipc.inboxOpenFile(projectId, path, line),
    // The auto mode chip (T-INV-48): the setting opens in the main window, where it is changed.
    openSettings: (projectId) => ipc.inboxOpenSettings(projectId),
  });

  // The decisions of every open project of the main window (the switcher shows their waiting counts).
  const tracked = new Set<string>();
  inbox.subscribe((s, prev) => {
    if (s.projects === prev.projects) return;
    const open = new Set(s.projects.map((p) => p.id));
    for (const id of open)
      if (!tracked.has(id)) {
        tracked.add(id);
        decisions.getState().track(id);
      }
    for (const id of [...tracked])
      if (!open.has(id)) {
        tracked.delete(id);
        decisions.getState().forget(id);
        // Its unsent answers go with it (they could no longer be saved here).
        const drafts = answering.drafts.getState();
        for (const d of unsentDrafts(drafts.drafts))
          if (d.projectId === id) drafts.discard(d.projectId, d.decisionId);
      }
  });

  // The unsent answers, for the close questions (sent when the list changes).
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
    reported = key;
    Promise.resolve()
      .then(() => ipc.inboxDrafts(list))
      .catch(() => undefined);
  });

  void decisions.getState().start();
  void inbox.getState().start();
  return { inbox, decisions, auto, answering };
}
