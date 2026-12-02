// The Documents window's composition root (TASK-000090, DEC-000042): the Documents panel's own store, views and
// services, over its own capability (capabilities/documents-window.json). One documents store per project it has
// shown, created when first needed and dropped when the project closes in the main window.
//
// - Files are read and saved through the same project-scoped, guarded commands as the panel's; the backups, the
//   `.editorconfig` rules, drafts of unsaved documents (when `documents.keepDrafts` is on) and the HTML view's page
//   tokens work as there.
// - Its tabs are reported per project (`documents_window_tabs`): the main window opens a document where it is,
//   watches the window's files and knows what it holds unsaved. The watcher's batches arrive on its own channel.
// - An open of a document that is open in the panel goes there ("one place at a time"); "Move to panel" hands a tab
//   over with its unsaved changes.
// - Closing the window with unsaved documents asks about each, project by project, as closing a tab does; closing a
//   project or Kodare first hands this window's unsaved documents of those projects back to the panel.
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { DocumentsWindowEvent, EffectiveSettings, WindowTab } from "../ipc/types";
import * as D from "../state/documents";
import {
  createDocumentsStore,
  targetId,
  type DocumentsStoreApi,
  type OpenTarget,
} from "../state/documentsStore";
import { createDraftKeeper, type DraftKeeper } from "../state/drafts";
import { createProjectTrust } from "../state/projectTrust";
import type { NoticeLevel } from "../state/notices";
import { editorPrefsStore, TAB_WIDTH_DEFAULT } from "../ui/documents/editorPrefs";
import type { DocumentsServices } from "../ui/documents/DocumentsHost";
import { formatJs } from "../ui/documents/format/formatter";
import { pruneViews, viewsOf } from "../ui/documents/viewState";
import { setShortcutOverrides } from "../ui/shortcuts";
import { openMessage, parseMessage } from "./messages";
import { createDocumentsWindowState, type DocumentsWindowStore } from "./windowState";

/** What the Documents window calls: only commands its capability grants (capabilities/documents-window.json). */
export type DocumentsWindowIpc = Pick<
  Ipc,
  | "fsReadFile"
  | "fsReadImage"
  | "fsWriteFile"
  | "fsListDir"
  | "fsEditorConfig"
  | "fsBackups"
  | "fsBackupRead"
  | "pageToken"
  | "pageOpenExternal"
  | "openUrl"
  | "clipboardWrite"
  | "revealInFileManager"
  | "gitDiff"
  | "gitBlame"
  | "gitCommit"
  | "gitCommitDiff"
  | "gitHistory"
  | "draftsWrite"
  | "draftsDelete"
  | "settingsLoad"
  | "projectTrustStatus"
  | "documentsWindowListen"
  | "documentsWindowWatchListen"
  | "documentsWindowTabs"
  | "documentsWindowToMain"
  | "documentsWindowReturned"
  | "documentsWindowOptionsSet"
  | "documentsWindowClose"
>;

export interface DocumentsWindowApp {
  window: DocumentsWindowStore;
  /** The project's documents in this window (created on first use). */
  storeFor(projectId: string): DocumentsStoreApi;
  services: DocumentsServices;
  /** "Move to panel": tab `id` goes to the main window's Documents panel with its unsaved changes. */
  moveToPanel(projectId: string, id: string): Promise<void>;
  /** Asks about every unsaved document, project by project; true when the window may close. */
  confirmClose(): Promise<boolean>;
}

interface Entry {
  store: DocumentsStoreApi;
  keeper: DraftKeeper;
  /** The tabs report last sent. */
  reported: string;
  dispose(): void;
}

/** A draft key of this window's untitled documents: never the panel's own "Untitled-1" of the same project. */
const windowKey = (key: string) => (key.startsWith("untitled:") ? `window-${key}` : key);

export function bootstrapDocumentsWindow(ipc: DocumentsWindowIpc): DocumentsWindowApp {
  const win = createDocumentsWindowState({
    setOptions: (alwaysOnTop, reopen) => ipc.documentsWindowOptionsSet(alwaysOnTop, reopen),
    close: () => ipc.documentsWindowClose(),
  });
  const notify = (text: string, _level?: NoticeLevel) => win.getState().notify(text);
  let settings: EffectiveSettings | null = null;
  const loadSettings = () =>
    Promise.resolve()
      .then(() => ipc.settingsLoad())
      .then(
        (loaded) => {
          settings = loaded.settings;
          setShortcutOverrides(settings.keyboard?.shortcuts ?? {});
          const tabWidth = settings.documents?.tabWidth ?? TAB_WIDTH_DEFAULT;
          const inlineBlame = settings.documents?.inlineBlame ?? true;
          editorPrefsStore.setState({ tabWidth, inlineBlame });
          const keep = settings.documents?.keepDrafts ?? false;
          for (const e of entries.values()) e.keeper.setEnabled(keep);
        },
        (e: unknown) => notify(`Could not read the settings: ${toIpcError(e).message}`),
      );

  const entries = new Map<string, Entry>();

  /** The window's tabs of a project, reported when they (or what is unsaved) changed. */
  const report = (projectId: string, entry: Entry): Promise<void> => {
    const tabs: WindowTab[] = entry.store.getState().docs.map((d) => ({
      id: d.id,
      path: d.kind === "file" ? d.path : null,
      root: d.root,
      unsaved: D.holdsUnsaved(d),
    }));
    const key = JSON.stringify(tabs);
    if (entry.reported === key) return Promise.resolve();
    entry.reported = key;
    return Promise.resolve()
      .then(() => ipc.documentsWindowTabs(projectId, tabs))
      .catch(() => {
        entry.reported = "";
      });
  };

  /** An open of a document that is open in the panel: it goes there (one place at a time). */
  const route = (projectId: string, target: OpenTarget): boolean => {
    // Decisions, tasks, Jira issues and pull requests (a link in a document) open in the panel (DEC-000042 `views`).
    const panelOnly = target.kind === "view" && !D.isWindowView(target.view);
    if (!panelOnly && !win.getState().panelTabs[projectId]?.includes(targetId(target)))
      return false;
    Promise.resolve()
      .then(() => ipc.documentsWindowToMain(projectId, openMessage(target), true))
      .catch((e: unknown) => notify(`Could not show it in Kodare: ${toIpcError(e).message}`));
    return true;
  };

  const storeFor = (projectId: string): DocumentsStoreApi => {
    const known = entries.get(projectId);
    if (known) return known.store;
    const store = createDocumentsStore(projectId, ipc, notify, {
      textMode: () => settings?.documents?.defaultMode ?? "view",
      editorConfig: (path, root) => ipc.fsEditorConfig(projectId, path, ...D.rootArg(root)),
      route: (target) => route(projectId, target),
    });
    const keeper = createDraftKeeper({
      projectId,
      docs: store,
      services: {
        write: (id, draft) => ipc.draftsWrite(id, { ...draft, key: windowKey(draft.key) }),
        // The main window offers the drafts of an earlier session; this window lists none.
        list: () => Promise.resolve([]),
        remove: (id, key) => ipc.draftsDelete(id, windowKey(key)),
      },
      enabled: settings?.documents?.keepDrafts ?? false,
      notify,
    });
    const entry: Entry = {
      store,
      keeper,
      reported: "",
      dispose: () => undefined,
    };
    const unsubscribe = store.subscribe((now, before) => {
      if (now.docs !== before.docs) void report(projectId, entry);
      if (!D.sameTabSet(now.docs, before.docs)) pruneViews(projectId, now.docs);
    });
    entry.dispose = () => {
      unsubscribe();
      keeper.dispose();
    };
    entries.set(projectId, entry);
    return store;
  };

  const trust = createProjectTrust({
    status: (id) => ipc.projectTrustStatus(id),
    set: () =>
      Promise.reject(new Error("trust the project in Kodare's main window (Settings › Project)")),
  });

  const services: DocumentsServices = {
    ipc,
    notify,
    formatJs,
    // No Explorer here: the save dialog starts at the project's root.
    explorerFolder: () => "",
    editorsFor: (projectId) => viewsOf(projectId).editors,
    editorConfig: (projectId, path, root) =>
      ipc.fsEditorConfig(projectId, path, ...D.rootArg(root)),
    trust,
    // "Move to panel" in a tab's menu: the tab goes back to the main window's Documents panel.
    otherPlace: {
      label: "Move to panel",
      move: (projectId, id) => void moveToPanel(projectId, id),
    },
    gitChanges: (projectId, listener) => {
      let set = gitListeners.get(projectId);
      if (!set) gitListeners.set(projectId, (set = new Set()));
      set.add(listener);
      return () => set.delete(listener);
    },
  };
  const gitListeners = new Map<string, Set<() => void>>();

  const moveToPanel = async (projectId: string, id: string) => {
    const store = entries.get(projectId)?.store;
    const doc = store?.getState().handOver(id);
    if (!store || !doc) return;
    store.getState().release(id);
    try {
      await ipc.documentsWindowToMain(projectId, { kind: "adopt", doc }, true);
    } catch (e) {
      store.getState().adopt(doc);
      notify(`Could not move ${doc.title} to the Documents panel: ${toIpcError(e).message}`);
    }
  };

  const unsavedIds = (store: DocumentsStoreApi) => {
    store.getState().flushEdits();
    return store
      .getState()
      .docs.filter((d) => D.holdsUnsaved(d))
      .map((d) => d.id);
  };

  let closing = false;
  const confirmClose = async (): Promise<boolean> => {
    if (closing) return false;
    closing = true;
    try {
      for (const [projectId, entry] of entries) {
        const ids = unsavedIds(entry.store);
        if (ids.length === 0) continue;
        // The question shows on that project's tabs.
        win.getState().ask(projectId);
        await entry.store.getState().whenSaved();
        if (!(await entry.store.getState().requestClose(ids))) return false;
      }
      // Reported before the window asks to close again, so the backend sees nothing unsaved.
      await Promise.all([...entries].map(([id, e]) => report(id, e)));
      return true;
    } finally {
      win.getState().ask(null);
      closing = false;
    }
  };

  /** A message from the main window, applied here. */
  const take = (projectId: string, body: unknown) => {
    const message = parseMessage(body);
    if (!message || !win.getState().projects.some((p) => p.id === projectId)) return;
    const s = storeFor(projectId).getState();
    switch (message.kind) {
      case "open":
        s.open(message.path, { ...message.options, here: true });
        if (message.options.preview !== true)
          s.requestFocus(D.fileDocId(message.path, message.options.root));
        break;
      case "view":
        if (D.isWindowView(message.view)) s.openView(message.view, true);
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

  /** Before projects or Kodare close: the unsaved documents of those projects go back to the panel. */
  const handBack = async (seq: number, projectIds: readonly string[]) => {
    const docs: { projectId: string; doc: D.Doc }[] = [];
    for (const projectId of projectIds) {
      const store = entries.get(projectId)?.store;
      if (!store) continue;
      // A save running now ends first (a tab being saved is not handed over).
      await store.getState().whenSaved();
      for (const id of unsavedIds(store)) {
        const doc = store.getState().handOver(id);
        if (!doc) continue;
        store.getState().release(id);
        docs.push({ projectId, doc });
      }
    }
    Promise.resolve()
      .then(() => ipc.documentsWindowReturned(seq, docs))
      .catch(() => undefined);
  };

  let closeAsked = 0;
  const onEvent = (event: DocumentsWindowEvent) => {
    if (event.kind === "message") return take(event.projectId, event.body);
    if (event.kind === "return") return void handBack(event.seq, event.projectIds);
    const first = win.getState().link.kind !== "live";
    win.getState().apply(event);
    // Projects closed in the main window: their stores go (their unsaved documents were handed back first).
    for (const [id, entry] of entries)
      if (!event.projects.some((p) => p.id === id)) {
        entry.dispose();
        entries.delete(id);
      }
    if (first) closeAsked = event.closeAsked;
    else if (event.closeAsked > closeAsked) {
      closeAsked = event.closeAsked;
      void confirmClose().then((ok) => {
        if (ok) win.getState().close();
      });
    }
  };

  void loadSettings().then(() =>
    Promise.resolve()
      .then(() => ipc.documentsWindowListen(onEvent))
      .then(
        () => win.getState().linked(true),
        (e: unknown) => win.getState().linked(false, toIpcError(e).message),
      ),
  );
  // File sync (T-M4-04): the watcher's batches for the open documents here; the global settings file too.
  Promise.resolve()
    .then(() =>
      ipc.documentsWindowWatchListen((batch) => {
        if (batch.globalSettings || batch.rescan) void loadSettings();
        if (batch.rescan) for (const e of entries.values()) void e.store.getState().recheck();
        for (const { id, root, paths } of batch.projects) {
          const entry = entries.get(id);
          if (!entry) continue;
          entry.store.getState().checkDisk(paths, root ?? "project");
          if (paths.some((p) => p === ".git" || p.startsWith(".git/")))
            gitListeners.get(id)?.forEach((l) => l());
        }
      }),
    )
    .catch((e: unknown) =>
      notify(`Changes on disk will not be noticed here: ${toIpcError(e).message}`),
    );

  return { window: win, storeFor, services, moveToPanel, confirmClose };
}
