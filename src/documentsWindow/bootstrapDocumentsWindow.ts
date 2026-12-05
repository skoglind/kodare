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
//   project or Kodare first hands this window's unsaved documents of those projects back to the panel. Then, when a
//   command runs in one of its terminals, it asks as the main window does about running jobs (TASK-000117, the same
//   CloseDialog): Cancel keeps everything, Close anyway closes the window and its shells end with it.
// - Its terminal pane (TASK-000100, DocumentsTerminal.tsx) uses its own `documents_terminal_*` commands; the terminal
//   font size and scrollback come from the settings like the editor's.
// - The editor follows each project's own indentation (TASK-000103) over the global one: read when the project's
//   store is made, again with the global settings and when one of its settings files changes.
import { createStore, type StoreApi } from "zustand/vanilla";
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
import {
  jobsQuestion,
  type CloseAnswer,
  type CloseFlowState,
  type CloseFlowStoreApi,
  type CloseQuestion,
} from "../state/closeFlow";
import { createStatusPoller, type StatusPoller } from "../terminal/statusPoller";
import { createProjectTrust } from "../state/projectTrust";
import type { NoticeLevel } from "../state/notices";
import {
  editorPrefsStore,
  projectIndentOf,
  setProjectIndent,
  TAB_WIDTH_DEFAULT,
} from "../ui/documents/editorPrefs";
import type { DocumentsServices } from "../ui/documents/DocumentsHost";
import { formatJs } from "../ui/documents/format/formatter";
import { pruneViews, viewsOf } from "../ui/documents/viewState";
import { setShortcutOverrides } from "../ui/shortcuts";
import type { TerminalSettings } from "../terminal/liveTerminals";
import { openMessage, parseMessage } from "./messages";
import { createDocumentsWindowState, type DocumentsWindowStore } from "./windowState";

/** What the Documents window calls: only commands its capability grants (capabilities/documents-window.json). */
export type DocumentsWindowIpc = Pick<
  Ipc,
  | "fsReadFile"
  | "fsReadImage"
  | "fsStat"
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
  // Its terminal pane (TASK-000100).
  | "documentsWindowTerminalSet"
  | "documentsTerminalSpawn"
  | "documentsTerminalWrite"
  | "documentsTerminalWriteBinary"
  | "documentsTerminalResize"
  | "documentsTerminalAck"
  | "documentsTerminalKill"
  | "documentsTerminalStatus"
  | "documentsTerminalCd"
  | "clipboardRead"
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
  /** Its commands, for the terminal pane (TASK-000100). */
  ipc: DocumentsWindowIpc;
  /** The terminal font size and scrollback from the settings (TASK-000100). */
  terminalSettings: StoreApi<TerminalSettings>;
  /** One status poller for its terminals (foreground program and folder; the close question, TASK-000117). */
  terminalStatus: StatusPoller;
  /** The close question about running jobs (TASK-000117), shown with the main window's CloseDialog. */
  closeQuestion: CloseFlowStoreApi;
}

/** What the close question names as closing (TASK-000117). */
export const CLOSING_SUBJECT = "the Documents window";

interface Entry {
  store: DocumentsStoreApi;
  keeper: DraftKeeper;
  /** The tabs report last sent. */
  reported: string;
  dispose(): void;
}

/** A project's settings files (`.kodare/settings.json`, `.kodare/config.json`), as the watcher names them. */
const isProjectSettingsFile = (path: string) =>
  path === ".kodare/settings.json" || path === ".kodare/config.json";

/** A draft key of this window's untitled documents: never the panel's own "Untitled-1" of the same project. */
const windowKey = (key: string) => (key.startsWith("untitled:") ? `window-${key}` : key);

export function bootstrapDocumentsWindow(ipc: DocumentsWindowIpc): DocumentsWindowApp {
  const win = createDocumentsWindowState({
    setOptions: (alwaysOnTop, reopen) => ipc.documentsWindowOptionsSet(alwaysOnTop, reopen),
    close: (jobsConfirmed) => ipc.documentsWindowClose(jobsConfirmed),
    setTerminal: (t) => ipc.documentsWindowTerminalSet(t.visible, t.split),
  });
  const terminalSettings = createStore<TerminalSettings>()(() => ({
    fontSize: 13,
    scrollback: 10_000,
  }));
  const notify = (text: string, _level?: NoticeLevel) => win.getState().notify(text);
  const terminalStatus = createStatusPoller({
    ptyStatus: (ids) => ipc.documentsTerminalStatus(ids),
  });
  // The close question about running jobs: one at a time, answered with Close anyway or Cancel.
  let answered: ((answer: CloseAnswer) => void) | null = null;
  const closeQuestion = createStore<CloseFlowState>()((set) => ({
    question: null,
    busy: false,
    answer(answer) {
      const done = answered;
      if (!done) return;
      answered = null;
      set({ question: null });
      done(answer);
    },
  }));
  const ask = (question: CloseQuestion) =>
    new Promise<CloseAnswer>((resolve) => {
      answered = resolve;
      closeQuestion.setState({ question });
    });
  let settings: EffectiveSettings | null = null;
  const loadSettings = () =>
    Promise.resolve()
      .then(() => ipc.settingsLoad())
      .then(
        (loaded) => {
          settings = loaded.settings;
          setShortcutOverrides(settings.keyboard?.shortcuts ?? {});
          if (settings.terminal) terminalSettings.setState(terminalPrefsOf(settings.terminal));
          const tabWidth = settings.documents?.tabWidth ?? TAB_WIDTH_DEFAULT;
          const inlineBlame = settings.documents?.inlineBlame ?? true;
          const scrollPastEnd = settings.documents?.scrollPastEnd ?? true;
          const minimap = settings.documents?.minimap ?? true;
          const indentWith = settings.documents?.indentWith ?? "auto";
          editorPrefsStore.setState({ tabWidth, indentWith, inlineBlame, scrollPastEnd, minimap });
          for (const id of entries.keys()) void loadProjectIndent(id);
          const keep = settings.documents?.keepDrafts ?? false;
          for (const e of entries.values()) e.keeper.setEnabled(keep);
        },
        (e: unknown) => notify(`Could not read the settings: ${toIpcError(e).message}`),
      );

  const entries = new Map<string, Entry>();

  /** Project `projectId`'s own indentation (TASK-000103); a failure keeps what is known (the global one at first). */
  const loadProjectIndent = (projectId: string) =>
    Promise.resolve()
      .then(() => ipc.settingsLoad(projectId))
      .then(
        (loaded) => {
          if (entries.has(projectId)) setProjectIndent(projectId, projectIndentOf(loaded.shared));
        },
        () => undefined,
      );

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
      setProjectIndent(projectId, null);
    };
    entries.set(projectId, entry);
    void loadProjectIndent(projectId);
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
  /** The last confirmed close ended running jobs (its Close anyway): the backend is told, so it does not ask again. */
  let jobsConfirmed = false;
  const confirmClose = async (): Promise<boolean> => {
    if (closing) return false;
    closing = true;
    jobsConfirmed = false;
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
      win.getState().ask(null);
      // A command running in one of its terminals: asked as the main window asks (TASK-000117).
      const projects = win.getState().projects;
      const question = await jobsQuestion(
        () =>
          terminalStatus
            .check(projects.map((p) => p.id))
            .then((list) => list.map((s) => ({ ...s, role: "documents" as const }))),
        new Map(projects.map((p) => [p.id, p.name])),
        true,
      );
      if (question) {
        if ((await ask({ ...question, subject: CLOSING_SUBJECT })) !== "close") return false;
        jobsConfirmed = true;
      }
      return true;
    } finally {
      win.getState().ask(null);
      if (answered) closeQuestion.getState().answer("cancel");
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
      case "terminals":
        // The main window's only.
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
        if (ok) win.getState().close(jobsConfirmed);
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
          if ((root ?? "project") === "project" && paths.some(isProjectSettingsFile))
            void loadProjectIndent(id);
          if (paths.some((p) => p === ".git" || p.startsWith(".git/")))
            gitListeners.get(id)?.forEach((l) => l());
        }
      }),
    )
    .catch((e: unknown) =>
      notify(`Changes on disk will not be noticed here: ${toIpcError(e).message}`),
    );

  return {
    window: win,
    storeFor,
    services,
    moveToPanel,
    confirmClose,
    ipc,
    terminalSettings,
    terminalStatus,
    closeQuestion,
  };
}

/** The terminal pane's font size and scrollback from the settings (TASK-000100). */
const terminalPrefsOf = (t: EffectiveSettings["terminal"]): TerminalSettings => ({
  fontSize: t.fontSize,
  scrollback: t.scrollback,
});
