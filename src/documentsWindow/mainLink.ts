// The main window's side of the Documents window (TASK-000090, DEC-000042). The window runs its own documents
// stores; this link keeps one document in one place:
//
// - `route`: a store of the panel asks before it opens a new tab. A document open in the window goes there; with
//   `documents.openIn` = "window", files, diffs, commits and histories go there too (Settings, decisions, tasks, Jira
//   issues and pull requests stay in the panel). The window opens if it is not open; it comes to the front unless the
//   open is a preview (an Explorer click keeps the keyboard in the Explorer).
// - "Move to window": the tab leaves the panel with its unsaved changes and joins the window's row.
// - The window's tabs per project (its report): where a document is, its files for the panel's watch set, and what it
//   holds unsaved.
// - `takeBack`: before projects or Kodare close, the window hands its unsaved documents of those projects back; they
//   join the panel, where the close questions ask about them.
// - Messages from the window: a tab moved to the panel, or an open of a document that is open here; "show the
//   project's terminals" when the window's terminal was refused by the terminal gate (TASK-000117).
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { DocumentsMainEvent, OpenIn, RootKind, WindowTab } from "../ipc/types";
import * as D from "../state/documents";
import { targetId, type DocumentsStoreApi, type OpenTarget } from "../state/documentsStore";
import type { NoticeLevel } from "../state/notices";
import { goesToWindow, openMessage, parseDoc, parseMessage, type DocMessage } from "./messages";

export interface DocumentsWindowLinkDeps {
  ipc: Pick<
    Ipc,
    | "documentsWindowOpen"
    | "documentsWindowSend"
    | "documentsWindowPanelTabs"
    | "documentsWindowMainListen"
    | "documentsWindowReturn"
  >;
  /** `documents.openIn` now. */
  openIn(): OpenIn;
  /** The project's documents while it is open (never creates a store). */
  documents(projectId: string): DocumentsStoreApi | undefined;
  /** A document lands in the panel: the project becomes the active one and Documents is shown. */
  showPanel(projectId: string): void;
  /** The project becomes the active one: its terminals show the terminal gate (TASK-000117). */
  showTerminals(projectId: string): void;
  /** The window's open files of a project changed: the project's watch set includes them. */
  windowFilesChanged(projectId: string): void;
  notify(text: string, level?: NoticeLevel): void;
}

export interface DocumentsWindowLink {
  /** Listens to the window's tabs and messages. */
  start(): Promise<void>;
  /** Whether an open would go to the window (nothing is sent): callers leave the panel hidden then. */
  takes(projectId: string, target: OpenTarget): boolean;
  /** A panel store's open of a new tab: true when the window takes it (and it is sent there). */
  route(projectId: string, target: OpenTarget): boolean;
  /** Opens (or focuses) the window. */
  open(): void;
  /** "Move to window": tab `id` of the panel goes to the window with its unsaved changes. */
  moveToWindow(projectId: string, id: string): Promise<void>;
  /** Whether tab `id` is open in the window. */
  inWindow(projectId: string, id: string): boolean;
  /** The window's open files of a project under `root` (for the watch set). */
  windowFiles(projectId: string, root: RootKind): string[];
  /** The panel's tabs of a project now (sent when they changed). */
  reportPanel(projectId: string, docs: readonly D.Doc[]): void;
  /** Before projects or Kodare close: the window's unsaved documents of those projects come back to the panel. */
  takeBack(projectIds: readonly string[]): Promise<void>;
}

export function createDocumentsWindowLink(deps: DocumentsWindowLinkDeps): DocumentsWindowLink {
  const { ipc, notify } = deps;
  const windowTabs = new Map<string, readonly WindowTab[]>();
  const reported = new Map<string, string>();

  const files = (tabs: readonly WindowTab[] | undefined, root: RootKind) =>
    (tabs ?? []).flatMap((t) => (t.path !== null && t.root === root ? [t.path] : []));

  /** A message from the window, applied to the panel. */
  const take = (projectId: string, message: DocMessage) => {
    const store = deps.documents(projectId);
    if (!store) return;
    if (message.kind === "terminals") return deps.showTerminals(projectId);
    const s = store.getState();
    deps.showPanel(projectId);
    switch (message.kind) {
      case "open":
        s.open(message.path, { ...message.options, here: true });
        break;
      case "view":
        s.openView(message.view, true);
        break;
      case "adopt":
        s.adopt(message.doc);
        break;
      case "show":
        s.activate(message.id);
        s.requestFocus(message.id);
        break;
    }
  };

  const onEvent = (event: DocumentsMainEvent) => {
    if (event.kind === "tabs") {
      const before = windowTabs.get(event.projectId);
      if (event.tabs.length > 0) windowTabs.set(event.projectId, event.tabs);
      else windowTabs.delete(event.projectId);
      const changed = (["project", "aiWorkspace", "prompts"] as const).some(
        (root) => files(before, root).join("\0") !== files(event.tabs, root).join("\0"),
      );
      if (changed) deps.windowFilesChanged(event.projectId);
      return;
    }
    const message = parseMessage(event.body);
    if (message) take(event.projectId, message);
  };

  /** Whether an open goes to the window: the document is there, or the setting sends it there and it is not open in
   * the panel. */
  const takes = (projectId: string, target: OpenTarget): boolean => {
    const id = targetId(target);
    if (windowTabs.get(projectId)?.some((t) => t.id === id)) return true;
    if (
      deps
        .documents(projectId)
        ?.getState()
        .docs.some((d) => d.id === id)
    )
      return false;
    return deps.openIn() === "window" && goesToWindow(target);
  };

  const send = (projectId: string, message: DocMessage, focus: boolean) =>
    Promise.resolve().then(() => ipc.documentsWindowSend(projectId, message, focus));

  return {
    start: () => Promise.resolve().then(() => ipc.documentsWindowMainListen(onEvent)),
    takes,
    route(projectId, target) {
      if (!takes(projectId, target)) return false;
      const preview = target.kind === "file" && target.options.preview === true;
      send(projectId, openMessage(target), !preview).catch((e: unknown) => {
        // The window cannot take it: it opens here instead.
        notify(`Could not open it in the Documents window: ${toIpcError(e).message}`);
        const s = deps.documents(projectId)?.getState();
        if (target.kind === "file") s?.open(target.path, { ...target.options, here: true });
        else s?.openView(target.view, true);
      });
      return true;
    },
    open() {
      Promise.resolve()
        .then(() => ipc.documentsWindowOpen())
        .catch((e: unknown) =>
          notify(`Could not open the Documents window: ${toIpcError(e).message}`),
        );
    },
    async moveToWindow(projectId, id) {
      const store = deps.documents(projectId);
      const doc = store?.getState().handOver(id);
      if (!store || !doc) return;
      // It leaves at once (nothing is typed into a tab on its way out); a failed send brings it back.
      store.getState().release(id);
      try {
        await send(projectId, { kind: "adopt", doc }, true);
      } catch (e) {
        store.getState().adopt(doc);
        notify(`Could not move ${doc.title} to the Documents window: ${toIpcError(e).message}`);
      }
    },
    inWindow: (projectId, id) => windowTabs.get(projectId)?.some((t) => t.id === id) ?? false,
    windowFiles: (projectId, root) => files(windowTabs.get(projectId), root),
    reportPanel(projectId, docs) {
      const ids = docs.map((d) => d.id);
      const key = ids.join("\0");
      if (reported.get(projectId) === key) return;
      reported.set(projectId, key);
      Promise.resolve()
        .then(() => ipc.documentsWindowPanelTabs(projectId, ids))
        .catch(() => reported.delete(projectId));
    },
    async takeBack(projectIds) {
      const holds = projectIds.some((id) => windowTabs.get(id)?.some((t) => t.unsaved));
      if (!holds) return;
      let returned: unknown[];
      try {
        returned = await ipc.documentsWindowReturn([...projectIds]);
      } catch (e) {
        notify(
          `Could not take the unsaved documents back from the Documents window: ${toIpcError(e).message}`,
          "error",
        );
        return;
      }
      for (const item of returned) {
        if (typeof item !== "object" || item === null) continue;
        const { projectId, doc } = item as { projectId?: unknown; doc?: unknown };
        const parsed = parseDoc(doc);
        const store = typeof projectId === "string" ? deps.documents(projectId) : undefined;
        if (parsed && store) store.getState().adopt(parsed);
      }
    },
  };
}
