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
import {
  createDraftKeeper,
  draftKey,
  unkeptCount,
  windowDrafts,
  type DraftKeeper,
} from "../state/drafts";
import { createProjectTrust } from "../state/projectTrust";
import type { NoticeLevel } from "../state/notices";
import type { DocumentsServices } from "../ui/documents/DocumentsHost";
import { pruneViews, resetPageRuns, viewsOf } from "../state/viewState";
import { setShortcutOverrides } from "../state/shortcuts";
import { openMessage, parseDoc, parseMessage } from "./messages";
import { createRemotePictures } from "./pictures";
import { createDocumentsWindowState, type DocumentsWindowStore } from "./windowState";
import { CLOSED_GATE } from "../state/terminalGate";

/** Only commands its capability grants (capabilities/documents-window.json). */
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
  | "sideWindowCloseHeard"
  | "runUnsavedLost"
>;

/** How long a close waits for the main window to take the unsaved documents over. */
const HAND_BACK_MS = 5000;

export interface DocumentsWindowApp {
  window: DocumentsWindowStore;
  storeFor(projectId: string): DocumentsStoreApi;
  services: DocumentsServices;
  moveToPanel(projectId: string, id: string): Promise<void>;
  confirmClose(): Promise<boolean>;
}

interface Entry {
  store: DocumentsStoreApi;
  keeper: DraftKeeper;
  keyOf(key: string): string;
  reported: string;
  dispose(): void;
}

export function bootstrapDocumentsWindow(ipc: DocumentsWindowIpc): DocumentsWindowApp {
  const win = createDocumentsWindowState({
    setAlwaysOnTop: (on) => ipc.documentsWindowOptionsSet(on),
    close: () => ipc.documentsWindowClose(),
  });
  const notify = (text: string, level?: NoticeLevel) => win.getState().notify(text, level);
  let settings: EffectiveSettings | null = null;
  let reads = 0;
  const loadSettings = () => {
    const read = ++reads;
    return ipc.settingsLoad().then(
      (loaded) => {
        if (read !== reads) return;
        settings = loaded.settings;
        setShortcutOverrides(settings.keyboard?.shortcuts ?? {});
        const keep = settings.documents?.keepDrafts ?? false;
        for (const e of entries.values()) e.keeper.setEnabled(keep);
      },
      (e: unknown) => {
        if (read === reads) notify(`Could not read the settings: ${toIpcError(e).message}`);
      },
    );
  };

  const entries = new Map<string, Entry>();

  const draftOf = (entry: Entry, d: D.Doc) => {
    const key = draftKey(d);
    return key === null ? null : entry.keyOf(key);
  };

  const report = (projectId: string, entry: Entry): Promise<void> => {
    const tabs: WindowTab[] = entry.store.getState().docs.map((d) => ({
      id: d.id,
      path: d.kind === "file" ? d.path : null,
      root: d.root,
      unsaved: D.holdsUnsaved(d),
      mode: d.mode,
      active: d.id === entry.store.getState().activeId,
      draft: draftOf(entry, d),
    }));
    const key = JSON.stringify(tabs);
    if (entry.reported === key) return Promise.resolve();
    entry.reported = key;
    return ipc.documentsWindowTabs(projectId, tabs).catch(() => {
      entry.reported = "";
    });
  };

  const route = (projectId: string, target: OpenTarget): boolean => {
    const panelOnly = target.kind === "view" && !D.isWindowView(target.view);
    if (!panelOnly && !win.getState().panelTabs[projectId]?.includes(targetId(target)))
      return false;
    ipc
      .documentsWindowToMain(projectId, openMessage(target), true)
      .catch((e: unknown) => notify(`Could not show it in Kodare: ${toIpcError(e).message}`));
    return true;
  };

  const storeFor = (projectId: string): DocumentsStoreApi => {
    const known = entries.get(projectId);
    if (known) return known.store;
    const store = createDocumentsStore(projectId, ipc, notify, {
      editorConfig: (path, root) => ipc.fsEditorConfig(projectId, path, root),
      route: (target) => route(projectId, target),
    });
    const { keyOf, services } = windowDrafts(ipc);
    const keeper = createDraftKeeper({
      projectId,
      docs: store,
      services,
      enabled: settings?.documents?.keepDrafts ?? false,
      notify,
    });
    const entry: Entry = {
      store,
      keeper,
      keyOf,
      reported: "",
      dispose: () => undefined,
    };
    const unsubscribe = store.subscribe((now, before) => {
      if (now.docs !== before.docs || now.activeId !== before.activeId)
        void report(projectId, entry);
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

  const pictures = createRemotePictures((projectId, message) =>
    ipc.documentsWindowToMain(projectId, message, false),
  );

  const services: DocumentsServices = {
    ipc,
    notify,
    explorerFolder: () => "",
    editorsFor: (projectId) => viewsOf(projectId).editors,
    editorConfig: (projectId, path, root) => ipc.fsEditorConfig(projectId, path, root),
    trust,
    gate: CLOSED_GATE,
    otherPlace: {
      label: "Move to panel",
      move: (projectId, id) => void moveToPanel(projectId, id),
    },
    commentDiff: (projectId, place) =>
      void ipc
        .documentsWindowToMain(projectId, { kind: "commentDiff", place }, true)
        .catch((e: unknown) => notify(`Could not show it in Kodare: ${toIpcError(e).message}`)),
    pictureReviews: pictures.reviews,
    gitChanges: (projectId, listener) => {
      let set = gitListeners.get(projectId);
      if (!set) gitListeners.set(projectId, (set = new Set()));
      set.add(listener);
      return () => set.delete(listener);
    },
  };
  const gitListeners = new Map<string, Set<() => void>>();

  const moveToPanel = async (projectId: string, id: string) => {
    const { store, keeper } = entries.get(projectId) ?? {};
    const doc = store?.getState().handOver(id);
    if (!store || !keeper || !doc) return;
    const arrived = keeper.handOver(id);
    store.getState().release(id);
    try {
      await ipc.documentsWindowToMain(projectId, { kind: "adopt", doc }, true);
      arrived();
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

  const handBacks = new Map<string, (taken: boolean) => void>();
  /** They close here only once the main window holds them with their drafts written. */
  const moveToMain = async (projectId: string, { store, keeper }: Entry): Promise<void> => {
    const docs = unsavedIds(store).map((id) => store.getState().handOver(id));
    if (docs.some((d) => d === null || !parseDoc(JSON.parse(JSON.stringify(d))))) return;
    const token = crypto.randomUUID();
    const taken = await new Promise<boolean>((resolve) => {
      handBacks.set(token, resolve);
      setTimeout(() => resolve(false), HAND_BACK_MS);
      ipc
        .documentsWindowToMain(projectId, { kind: "handBack", token, docs }, false)
        .catch(() => resolve(false));
    });
    handBacks.delete(token);
    store.getState().flushEdits();
    const now = store.getState().docs;
    const same = docs.every((sent) => {
      const doc = now.find((d) => d.id === sent!.id);
      return doc !== undefined && D.currentText(doc) === D.currentText(sent!);
    });
    if (taken && same) {
      for (const doc of docs) store.getState().release(doc!.id);
      await keeper.flush();
      return;
    }
    await ipc
      .documentsWindowToMain(projectId, { kind: "handBackOff", token }, false)
      .catch(() => undefined);
    if (!taken) notify("Kodare's main window could not take over the unsaved documents");
  };

  let closing = false;
  const confirmClose = async (): Promise<boolean> => {
    if (closing) return false;
    closing = true;
    try {
      for (const [projectId, entry] of entries) {
        if (unsavedIds(entry.store).length === 0) continue;
        if (settings?.documents?.keepDrafts) {
          await entry.store.getState().whenSaved();
          if (unsavedIds(entry.store).length > 0) await moveToMain(projectId, entry);
        }
        const ids = unsavedIds(entry.store);
        if (ids.length === 0) continue;
        win.getState().ask(projectId);
        await entry.store.getState().whenSaved();
        if (!(await entry.store.getState().requestClose(ids))) return false;
      }
      // Reported before the window asks to close again, so the backend sees nothing unsaved.
      // The drafts of what was moved, saved or discarded are deleted before the page goes.
      await Promise.all([...entries].flatMap(([id, e]) => [report(id, e), e.keeper.flush()]));
      win.getState().ask(null);
      return true;
    } finally {
      win.getState().ask(null);
      closing = false;
    }
  };

  const take = (projectId: string, body: unknown) => {
    const message = parseMessage(body);
    if (!message || !win.getState().projects.some((p) => p.id === projectId)) return;
    if (message.kind === "handedBack") {
      handBacks.get(message.token)?.(message.taken);
      return;
    }
    if (message.kind === "pictures" || message.kind === "pictureDone") {
      pictures.take(projectId, message);
      return;
    }
    const s = storeFor(projectId).getState();
    switch (message.kind) {
      case "open":
        s.open(message.path, { ...message.options, here: true });
        if (message.options.preview !== true)
          s.requestFocus(D.fileDocId(message.path, message.options.root));
        break;
      case "view":
        if (D.isWindowView(message.view)) s.openView(message.view, true, message.preview);
        break;
      case "adopt":
        s.adopt(message.doc);
        void entries.get(projectId)?.keeper.flush();
        break;
      case "show":
        s.activate(message.id);
        s.requestFocus(message.id);
        break;
      case "moved":
        s.pathMoved(message.from, message.to, message.root);
        break;
      case "handBack":
      case "handBackOff":
        break;
    }
  };

  const handBack = async (seq: number, projectIds: readonly string[]) => {
    const docs: { projectId: string; doc: D.Doc }[] = [];
    const kept: { projectId: string; kept: string }[] = [];
    const held: { store: DocumentsStoreApi; id: string }[] = [];
    for (const projectId of projectIds) {
      const store = entries.get(projectId)?.store;
      if (!store) continue;
      // A tab being saved is not handed over.
      await store.getState().whenSaved();
      for (const id of unsavedIds(store)) {
        const doc = store.getState().handOver(id);
        if (!doc) continue;
        // The main window could not read it and has no way back: it stays here, with its unsaved
        // text.
        if (!parseDoc(JSON.parse(JSON.stringify(doc)))) {
          kept.push({ projectId, kept: doc.title });
          continue;
        }
        held.push({ store, id });
        docs.push({ projectId, doc });
      }
    }
    const n = kept.length;
    if (n > 0)
      notify(
        `${n} unsaved document${n === 1 ? "" : "s"} could not be handed back to Kodare and stay${n === 1 ? "s" : ""} in this window.`,
      );
    // The tabs stay here until the main window has taken the documents.
    ipc
      .documentsWindowReturned(seq, [...docs, ...kept])
      .then((taken) => {
        if (taken) for (const { store, id } of held) store.getState().release(id);
      })
      .catch((e: unknown) =>
        notify(`Could not hand the unsaved documents back to Kodare: ${toIpcError(e).message}`),
      );
  };

  const sessionEnded = async () => {
    const keep = settings?.documents?.keepDrafts ?? false;
    let lost = 0;
    for (const e of entries.values()) {
      e.store.getState().flushEdits();
      lost += unkeptCount(e.store.getState().docs, keep);
    }
    await Promise.all([
      lost > 0 ? ipc.runUnsavedLost(lost).catch(() => undefined) : undefined,
      ...[...entries.values()].map((e) => e.keeper.flush()),
    ]);
  };

  const trustChanged = (projectId: string, trusted: boolean) => {
    if (!win.getState().projects.some((p) => p.id === projectId)) return;
    if (!trusted) {
      // At once, whatever the status answers: a revoked project's pages stop.
      resetPageRuns(projectId);
      trust.getState().forget(projectId);
    }
    trust.getState().load(projectId);
  };

  let closeAsked = 0;
  const onEvent = (event: DocumentsWindowEvent) => {
    if (event.kind === "message") return take(event.projectId, event.body);
    if (event.kind === "return") return void handBack(event.seq, event.projectIds);
    if (event.kind === "sessionEnd") return void sessionEnded();
    if (event.kind === "trust") return trustChanged(event.projectId, event.trusted);
    const known = new Set(win.getState().projects.map((p) => p.id));
    win.getState().apply(event);
    for (const { id } of event.projects) if (!known.delete(id)) trust.getState().load(id);
    for (const id of known) trust.getState().forget(id);
    for (const [id, entry] of entries)
      if (!event.projects.some((p) => p.id === id)) {
        entry.dispose();
        entries.delete(id);
        pictures.forget(id);
      }
    if (event.closeAsked > closeAsked) {
      closeAsked = event.closeAsked;
      ipc.sideWindowCloseHeard().catch(() => undefined);
      void confirmClose().then((ok) => {
        if (ok) win.getState().close();
      });
    }
  };

  void loadSettings().then(() =>
    ipc.documentsWindowListen(onEvent).then(
      () => win.getState().linked(true),
      (e: unknown) => win.getState().linked(false, toIpcError(e).message),
    ),
  );
  ipc
    .documentsWindowWatchListen((batch) => {
      if (batch.globalSettings || batch.rescan) void loadSettings();
      if (batch.rescan) for (const e of entries.values()) void e.store.getState().recheck();
      for (const { id, root, paths } of batch.projects) {
        const entry = entries.get(id);
        if (!entry) continue;
        entry.store.getState().checkDisk(paths, root ?? "project");
        if (paths.some((p) => p === ".git" || p.startsWith(".git/")))
          gitListeners.get(id)?.forEach((l) => l());
      }
    })
    .catch((e: unknown) =>
      notify(`Changes on disk will not be noticed here: ${toIpcError(e).message}`),
    );

  return {
    window: win,
    storeFor,
    services,
    moveToPanel,
    confirmClose,
  };
}
