import { createStore, type StoreApi } from "zustand/vanilla";
import type { Ipc } from "../ipc/commands";
import { reasonAbout, toIpcError } from "../ipc/errors";
import type { Baseline, EditorConfig, RootKind } from "../ipc/types";
import { createDiskCheck, type Checked } from "./diskCheck";
import * as D from "./documents";
import { exactPath } from "./wirePath";
import { applyEditorConfig } from "./whitespace";
import type { NoticeLevel } from "./notices";

/** `queue` holds the tabs still to close; the first one is being asked about. */
interface PendingClose {
  queue: string[];
}

type SaveResult = "saved" | "unchanged" | "busy" | "conflict" | "needsPath" | "failed";
/** Nothing was written. `force` repeats an overwrite the user had already confirmed. */
interface BackupFailure {
  /** A rename meanwhile keeps the question. */
  uid: number;
  title: string;
  message: string;
  force: boolean;
  /**
   * With `force`: the version on disk the user chose to overwrite. A newer one written meanwhile is
   * a conflict again, never overwritten unseen.
   */
  overwrites?: Baseline | null;
}

export type SaveAsResult = "saved" | "exists" | "openDirty" | { failed: string };

export interface OpenOptions {
  goto?: D.GoTo;
  mode?: D.DocMode;
  preview?: boolean;
  root?: RootKind;
  anchor?: string;
}

/** A store with `route` asks it before it opens a new tab. */
export type OpenTarget =
  | { kind: "file"; path: string; options: OpenOptions }
  | { kind: "view"; view: D.ViewId; preview?: boolean };

export const targetId = (t: OpenTarget): string =>
  t.kind === "file" ? D.fileDocId(t.path, t.options.root) : D.viewTabId(t.view);

export interface DocumentsStore extends D.DocumentsModel {
  pendingClose: PendingClose | null;
  move(id: string, to: number): void;
  /** Only for a tab that is here; another tab becoming the active one ends it. */
  requestFocus(id: string): void;
  /** An untitled document, or a file tab's "Save as…". */
  saveAs: string | null;
  /** Its view should take the keyboard focus. */
  focusRequest: string | null;
  backupFailed: BackupFailure | null;
  /** That document once; the next save backs up again. */
  saveWithoutBackup(): Promise<SaveResult>;
  dismissBackupFailed(): void;
  /**
   * `defer`: read only when it first becomes the active tab. `preview`: false pins a preview tab;
   * unset leaves an open tab as it is. Absent `root`: the project.
   */
  open(
    path: string,
    options?: OpenOptions & {
      defer?: boolean;
      /** Whatever `route` would say. */
      here?: boolean;
    },
  ): void;
  pin(id: string): void;
  newUntitled(): void;
  /** Reads a tab opened with `defer`, though it is not the active one. */
  read(id: string): void;
  /** Unsaved text from an earlier session: neither the active tab nor the focus changes. */
  addUntitled(number: number, text: string): D.Doc;
  openView(view: D.ViewId, here?: boolean, preview?: boolean): void;
  /**
   * With the keystrokes its view still holds; null when it cannot move or a save of it is running.
   */
  handOver(id: string): D.Doc | null;
  /** The tab went to the other place: it closes without a question. */
  release(id: string): void;
  /**
   * Resolves to its id here. A tab of the same file with unsaved changes is kept, and the incoming
   * text opens as a new untitled document.
   */
  adopt(doc: D.Doc): string;
  showDocuments(prefer: string | null): void;
  activate(id: string): void;
  setMode(id: string, mode: D.DocMode): void;
  setScroll(id: string, scrollTop: number): void;
  setTree(id: string, tree: D.TreeState): void;
  edit(id: string, text: string): void;
  gotoDone(id: string): void;
  anchorDone(id: string): void;
  focusDone(): void;
  /**
   * An untitled one opens the save dialog instead. During a save of the same tab: once more when
   * that one has saved, with the text as it is then.
   */
  save(id: string): Promise<SaveResult>;
  /**
   * One after another. "busy": a save still running when its turn came. "needsPath": untitled, the
   * caller opens its save dialog. A failure says so, and the rest are still saved.
   */
  saveMany(ids: readonly string[]): Promise<Map<string, SaveResult>>;
  /** False: nothing opens, its text cannot be edited. */
  requestSaveAs(id: string): boolean;
  /** Never overwrites. A file tab's old file stays as it is on disk. */
  saveAsPath(id: string, path: string): Promise<SaveAsResult>;
  cancelSaveAs(): void;
  /** True when all of them closed; false when the user cancelled or a save failed. */
  requestClose(ids: string[]): Promise<boolean>;
  /** The caller asked already. */
  closeAnswered(id: string): void;
  answerClose(answer: "save" | "discard" | "cancel"): Promise<void>;
  pathMoved(from: string, to: string, root?: RootKind): void;
  checkDisk(paths: readonly string[], root?: RootKind): void;
  /** Absent `ids`: every one. For when watching fails. */
  recheck(ids?: readonly string[]): Promise<Checked>;
  compare(id: string, on: boolean): void;
  dismissSaveError(id: string): void;
  /** The caller has asked the user. */
  overwriteDisk(id: string): Promise<SaveResult>;
  /** The caller has asked the user. */
  discardMine(id: string): void;
  /**
   * Large documents pass edits on after a delay; a reload from disk asks for them first. Null
   * unregisters.
   */
  setFlusher(key: string, flush: (() => void) | null): void;
  flushEdits(): void;
  whenSaved(): Promise<void>;
}

export type DocumentsStoreApi = StoreApi<DocumentsStore>;

/**
 * Unsaved work a view tab holds outside the store (a task document's edits). `save` says itself why
 * not.
 */
interface ViewUnsaved {
  save(): Promise<boolean>;
  discard(): void;
}

interface DocumentsStoreOptions {
  onCreated?(path: string): void;
  viewUnsaved?(doc: D.Doc): ViewUnsaved | null;
  /** Something half-written belongs to it, also when it is kept without a question. */
  viewBegun?(view: D.ViewId): boolean;
  /** Before another tab becomes the active one: its view leaves the page without a blur. */
  leaving?(): void;
  /** True when the other place takes the open; then nothing opens here. */
  route?(target: OpenTarget): boolean;
  /** Read before every save. Without it, or when it fails, the text is written as typed. */
  editorConfig?(path: string, root: RootKind): Promise<EditorConfig | null>;
}

export function createDocumentsStore(
  projectId: string,
  ipc: Pick<Ipc, "fsReadFile" | "fsWriteFile">,
  notify: (text: string, level?: NoticeLevel) => void,
  options: DocumentsStoreOptions = {},
): DocumentsStoreApi {
  let nextToken = 1;
  /** By editor key, which survives a rename. */
  const saving = new Map<string, Promise<SaveResult>>();
  const queued = new Map<string, Promise<SaveResult>>();
  const running = (key: string, run: Promise<SaveResult>) => {
    const done = run.finally(() => saving.delete(key));
    saving.set(key, done);
    return done;
  };
  let answering = false;
  let closeDone: ((closed: boolean) => void) | null = null;
  /** Read tokens of tabs not read yet. */
  const deferred = new Set<number>();
  let suppressRead = false;

  return createStore<DocumentsStore>()((set, get) => {
    const model = (): D.DocumentsModel => ({ docs: get().docs, activeId: get().activeId });
    const readIfDeferred = (id: string | null) => {
      const doc = id === null ? undefined : find(id);
      if (doc?.load.status === "loading" && deferred.delete(doc.loadToken))
        read(doc, doc.loadToken);
    };
    const apply = (m: D.DocumentsModel) => {
      const switched = m.activeId !== get().activeId;
      if (switched) options.leaving?.();
      if (m.docs !== get().docs || switched) set({ docs: m.docs, activeId: m.activeId });
      if (switched && get().focusRequest !== m.activeId) set({ focusRequest: null });
      // Tabs closed before they were active are forgotten.
      if (switched && !suppressRead) readIfDeferred(m.activeId);
      for (const token of deferred) {
        if (!m.docs.some((d) => d.loadToken === token)) deferred.delete(token);
      }
    };
    const find = (id: string) => get().docs.find((d) => d.id === id);

    const finishClose = (closed: boolean) => {
      set({ pendingClose: null, focusRequest: get().activeId });
      const done = closeDone;
      closeDone = null;
      done?.(closed);
    };

    const viewUnsaved = (doc: D.Doc | undefined): ViewUnsaved | null =>
      doc?.kind === "view" ? (options.viewUnsaved?.(doc) ?? null) : null;

    /**
     * Before the preview tab gives its place to `next`: it hands over the keystrokes its view still
     * holds, and stays when something in it is half-written.
     */
    const settlePreview = (next: string) => {
      const old = get().docs.find((d) => d.preview && d.id !== next);
      if (!old) return;
      flushers.get(D.editorKey(old))?.();
      const view = D.viewOf(old);
      if (view !== null && options.viewBegun?.(view)) apply(D.pin(model(), old.id));
    };

    const closeTab = (id: string) => {
      const doc = find(id);
      if (!doc) return;
      apply(D.close(model(), id));
    };

    const continueClosing = (queue: string[]) => {
      let rest = queue;
      while (rest.length > 0) {
        const doc = find(rest[0]!);
        if (doc && (D.holdsUnsaved(doc) || viewUnsaved(doc))) {
          set({ pendingClose: { queue: rest } });
          return;
        }
        if (doc) closeTab(doc.id);
        rest = rest.slice(1);
      }
      finishClose(true);
    };

    /** A failed lookup never stops a save. */
    const forDisk = async (
      read: NonNullable<DocumentsStoreOptions["editorConfig"]>,
      path: string,
      root: RootKind,
      text: string,
    ): Promise<string> => {
      try {
        return applyEditorConfig(text, await read(path, root));
      } catch {
        return text;
      }
    };

    /** What the view still holds is part of the text. */
    const flushed = (id: string) => {
      const doc = find(id);
      if (doc) flushers.get(D.editorKey(doc))?.();
      return find(id);
    };
    const save = async (id: string): Promise<SaveResult> => {
      const doc = flushed(id);
      if (!doc) return "failed";
      if (doc.kind === "view") return "unchanged";
      if (doc.kind === "untitled" || doc.path === null) {
        set({ saveAs: id });
        return "needsPath";
      }
      const key = D.editorKey(doc);
      // Before the look at the text: edits undone during a save leave a clean tab whose text is not
      // what that writes.
      if (saving.has(key)) return "busy";
      // A file deleted on disk is written even without edits: Save recreates it.
      if ((!D.isDirty(doc) && doc.sync.kind !== "deleted") || !D.isEditableText(doc))
        return "unchanged";
      return running(key, write(doc));
    };
    /** One more save however often it is asked for. */
    const saveOrQueue = async (id: string): Promise<SaveResult> => {
      const doc = find(id);
      const key = doc ? D.editorKey(doc) : "";
      const first = saving.get(key);
      if (!doc || !first) return save(id);
      const next =
        queued.get(key) ??
        first
          .catch((): SaveResult => "failed")
          .then((result) => {
            queued.delete(key);
            // A conflict or a failure was said: the user answers it first.
            if (result !== "saved") return result;
            flushers.get(key)?.();
            const now = get().docs.find((d) => d.uid === doc.uid);
            return now ? saveOrQueue(now.id) : "unchanged";
          });
      queued.set(key, next);
      return next;
    };
    const write = async (
      doc: D.Doc,
      force = false,
      noBackup = false,
      overwrites: Baseline | null = null,
    ): Promise<SaveResult> => {
      const typed = D.currentText(doc);
      const current = () => get().docs.find((d) => d.uid === doc.uid);
      // `overwrites`: the version on disk the user chose to overwrite (and only that one).
      if (doc.sync.kind === "conflict" && !force && overwrites === null) {
        notify(
          `${doc.title} changed on disk: choose to overwrite it or to discard your changes first`,
        );
        return "conflict";
      }
      const expected = overwrites ?? (doc.sync.kind === "deleted" ? null : D.baselineOf(doc));
      const sent = force && overwrites === null;
      try {
        // The tab then holds what was written: the editor shows the trimmed text.
        const text = options.editorConfig
          ? await forDisk(options.editorConfig, doc.path!, doc.root, typed)
          : typed;
        const how = { expected, force: sent, root: doc.root, noBackup };
        const outcome = await ipc.fsWriteFile(projectId, doc.path!, text, how);
        if (outcome.kind === "conflict") {
          // Changed on disk since it was read: nothing is overwritten; the tab shows the conflict.
          diskCheck.check([doc.path!], doc.root);
          return "conflict";
        }
        const now = current();
        // A check started before this save would compare with the old baseline.
        diskCheck.invalidate(doc.uid);
        if (now) {
          const latest = D.currentText(now);
          apply(D.saved(model(), now.id, text, outcome.baseline));
          // Typing during the save: the newer text stays as an edit on top of what was saved.
          if (latest !== typed) apply(D.edit(model(), now.id, latest));
        } else diskCheck.check([doc.path!], doc.root); // Perhaps opened again meanwhile.
        return "saved";
      } catch (e) {
        const err = toIpcError(e);
        // Nothing written: the panel asks whether to save once without a backup. A second failure
        // while one is asked about is only said.
        if (err.kind === "BackupFailed" && !noBackup && get().backupFailed === null) {
          const disk = doc.sync.kind === "conflict" ? doc.sync.disk : null;
          set({
            backupFailed: {
              uid: doc.uid,
              title: doc.title,
              message: err.message,
              force,
              overwrites: force && disk?.kind === "text" ? disk.baseline : null,
            },
          });
          return "failed";
        }
        // Without the file's path: the notice and the tab name the file.
        const reason = reasonAbout(err.message, exactPath(doc.path ?? ""));
        notify(`Could not save ${doc.title}: ${reason}`, "error");
        const failed = current();
        if (failed) apply(D.saveFailed(model(), failed.id, reason));
        return "failed";
      }
    };

    const flushers = new Map<string, () => void>();
    const diskCheck = createDiskCheck({
      projectId,
      ipc,
      model,
      apply,
      flush: (key) => flushers.get(key)?.(),
      notify,
    });

    const read = (doc: D.Doc, token: number) => {
      ipc.fsReadFile(projectId, doc.path!, D.readsAsText(doc), doc.root).then(
        (content) => {
          apply(D.loaded(model(), token, content));
          // The mode may have changed while it was read.
          reloadIfNeeded(doc.id);
        },
        (e: unknown) =>
          apply(
            D.loadFailed(model(), token, reasonAbout(toIpcError(e).message, exactPath(doc.path!))),
          ),
      );
    };
    /** Never with unsaved edits. */
    const reloadIfNeeded = (id: string) => {
      const doc = find(id);
      if (!doc || !D.needsReload(doc) || D.isDirty(doc)) return;
      const token = nextToken++;
      apply(D.reloading(model(), id, token));
      read(find(id)!, token);
    };

    return {
      ...D.EMPTY_DOCUMENTS,
      pendingClose: null,
      saveAs: null,
      focusRequest: null,
      backupFailed: null,
      move: (id, to) => apply(D.moveTab(model(), id, to)),
      requestFocus: (id) => {
        if (find(id)) set({ focusRequest: id });
      },
      async saveWithoutBackup() {
        const asked = get().backupFailed;
        if (!asked) return "unchanged";
        set({ backupFailed: null });
        const doc = get().docs.find((d) => d.uid === asked.uid);
        if (!doc || doc.path === null || !D.isEditableText(doc)) return "unchanged";
        const key = D.editorKey(doc);
        if (saving.has(key)) return "busy";
        // Never forced: a confirmed overwrite goes against the version on disk the user saw, so a
        // newer one is a conflict again.
        const overwrites = asked.force ? (asked.overwrites ?? null) : null;
        try {
          return await running(key, write(doc, false, true, overwrites));
        } finally {
          set({ focusRequest: get().activeId });
        }
      },
      dismissBackupFailed() {
        if (get().backupFailed) set({ backupFailed: null, focusRequest: get().activeId });
      },
      open(path, opts) {
        const id = D.fileDocId(path, opts?.root);
        if (!opts?.here && !opts?.defer && options.route && !get().docs.some((d) => d.id === id)) {
          const { goto, mode, preview, root, anchor } = opts ?? {};
          const target: OpenOptions = { goto, mode, preview, root, anchor };
          for (const k of Object.keys(target) as (keyof OpenOptions)[])
            if (target[k] === undefined) delete target[k];
          if (options.route({ kind: "file", path, options: target })) return;
        }
        if (opts?.preview) settlePreview(id);
        if (get().docs.some((d) => d.id === id)) {
          apply(D.openFile(model(), path, opts));
          reloadIfNeeded(id);
          return;
        }
        const token = nextToken++;
        if (opts?.defer) {
          // Not read now, although the new tab is active for the moment; the next activation reads
          // it.
          deferred.add(token);
          suppressRead = true;
        }
        try {
          apply(D.openFile(model(), path, { ...opts, token }));
        } finally {
          suppressRead = false;
        }
        if (!opts?.defer) read(find(id)!, token);
      },
      openView(view, here, preview) {
        const id = D.viewTabId(view);
        const open = get().docs.some((d) => d.id === id);
        const target: OpenTarget = { kind: "view", view, ...(preview ? { preview } : {}) };
        if (!here && !open && options.route?.(target)) return;
        if (preview) settlePreview(id);
        apply(D.openView(model(), view, preview));
      },
      handOver(id) {
        const doc = find(id);
        if (!doc || !D.isMovable(doc) || saving.has(D.editorKey(doc))) return null;
        // What the view still holds is part of the text handed over.
        flushers.get(D.editorKey(doc))?.();
        const now = find(id)!;
        return { ...now, compare: false };
      },
      release(id) {
        if (!find(id)) return;
        apply(D.close(model(), id));
        // The tab is no longer here to ask about.
        const pending = get().pendingClose;
        if (pending?.queue.includes(id))
          set({ pendingClose: { queue: pending.queue.filter((q) => q !== id) } });
        if (get().saveAs === id) set({ saveAs: null });
      },
      adopt(doc) {
        const token = nextToken++;
        const same = doc.kind === "untitled" ? undefined : find(doc.id);
        // Unsaved work here is never replaced: the incoming text becomes a new untitled document.
        if (same && D.holdsUnsaved(same)) {
          apply(D.newUntitled(model()));
          const id = get().activeId!;
          apply(D.edit(model(), id, D.currentText(doc)));
          notify(
            `${doc.title} has unsaved changes here already; the moved text opened as ${find(id)?.title ?? "a new document"}.`,
          );
          set({ focusRequest: id });
          return id;
        }
        apply(D.adopt(model(), doc, token));
        const id = get().activeId!;
        const now = find(id)!;
        if (now.kind === "file" && now.path !== null) {
          if (now.load.status === "loading") read(now, token);
          // It may have changed on disk while it moved.
          else void diskCheck.check([now.path], now.root);
        }
        set({ focusRequest: id });
        return id;
      },
      newUntitled() {
        apply(D.newUntitled(model()));
        set({ focusRequest: get().activeId });
      },
      read: readIfDeferred,
      addUntitled(number, text) {
        const before = get().activeId;
        const m = D.newUntitled(model(), number);
        const id = m.activeId!;
        apply({ ...D.edit(m, id, text), activeId: before ?? id });
        return find(id)!;
      },
      pin: (id) => apply(D.pin(model(), id)),
      showDocuments: (prefer) => {
        apply(D.showDocuments(model(), prefer));
        const id = get().activeId;
        if (id !== null) readIfDeferred(id);
      },
      activate: (id) => {
        apply(D.activate(model(), id));
        readIfDeferred(id);
      },
      setMode: (id, mode) => {
        apply(D.setMode(model(), id, mode));
        reloadIfNeeded(id);
      },
      setScroll: (id, top) => apply(D.setScroll(model(), id, top)),
      setTree: (id, tree) => apply(D.setTree(model(), id, tree)),
      edit: (id, text) => {
        // Edits undone during a conflict take the disk version: shown as a reload.
        const before = find(id);
        apply(D.edit(model(), id, text));
        const after = before && get().docs.find((d) => d.uid === before.uid);
        if (after?.sync.kind === "reloaded" && before!.sync.kind !== "reloaded")
          diskCheck.showReloaded(after.uid);
      },
      gotoDone: (id) => apply(D.gotoDone(model(), id)),
      anchorDone: (id) => apply(D.anchorDone(model(), id)),
      focusDone: () => set({ focusRequest: null }),
      save: saveOrQueue,
      async saveMany(ids) {
        const results = new Map<string, SaveResult>();
        for (const id of ids) {
          const doc = flushed(id);
          if (!doc || !(D.holdsUnsaved(doc) || saving.has(D.editorKey(doc))))
            results.set(id, "unchanged");
          else if (doc.kind === "untitled" || doc.path === null) results.set(id, "needsPath");
          else {
            let result = await save(id);
            if (result === "busy") {
              await get().whenSaved();
              result = await save(id);
            }
            results.set(id, result);
          }
        }
        return results;
      },
      requestSaveAs(id) {
        const doc = find(id);
        const can =
          !!doc && (doc.kind === "untitled" || (doc.kind === "file" && D.isEditableText(doc)));
        if (can) {
          // What the view still holds is part of the text saved.
          flushers.get(D.editorKey(doc))?.();
          set({ saveAs: id });
        }
        return can;
      },
      async saveAsPath(id, path) {
        const doc = find(id);
        if (!doc) return { failed: "the document is no longer open" };
        // A dirty tab of the same file (deleted on disk meanwhile) is never replaced.
        if (D.dirtyTabAt(model(), path, id)) return "openDirty";
        const typed = D.currentText(doc);
        try {
          // The new file's own `.editorconfig` rules.
          const text = options.editorConfig
            ? await forDisk(options.editorConfig, path, "project", typed)
            : typed;
          // `expected = null`: create only; an existing file stays untouched.
          const outcome = await ipc.fsWriteFile(projectId, path, text, { expected: null });
          if (outcome.kind === "conflict") return "exists";
          const latest = D.currentText(find(id) ?? doc);
          // A check of the old file started before this is about another file now.
          diskCheck.invalidate(doc.uid);
          apply(D.bind(model(), id, path, text, outcome.baseline));
          // Typing during the write stays as an edit.
          if (latest !== typed) apply(D.edit(model(), D.fileDocId(path), latest));
          set({ saveAs: null, focusRequest: D.fileDocId(path) });
          options.onCreated?.(path);
          // A close that waited for this save continues.
          const pending = get().pendingClose;
          if (pending?.queue[0] === id)
            continueClosing([D.fileDocId(path), ...pending.queue.slice(1)]);
          return "saved";
        } catch (e) {
          return { failed: toIpcError(e).message };
        }
      },
      cancelSaveAs() {
        // Cancelling the dialog during a close cancels the close too.
        set({ saveAs: null, focusRequest: get().activeId });
        if (get().pendingClose) finishClose(false);
      },
      closeAnswered(id) {
        if (!find(id)) return;
        closeTab(id);
        set({ focusRequest: get().activeId });
      },
      requestClose(ids) {
        ids.forEach(flushed);
        // A new request ends an unanswered one as cancelled.
        if (closeDone) finishClose(false);
        return new Promise<boolean>((resolve) => {
          closeDone = resolve;
          continueClosing(ids);
        });
      },
      async answerClose(answer) {
        const pending = get().pendingClose;
        const id = pending?.queue[0];
        if (!pending || id === undefined || answering) return;
        if (answer === "cancel") {
          finishClose(false);
          return;
        }
        const held = viewUnsaved(find(id));
        if (answer === "discard") {
          held?.discard();
          closeTab(id);
          continueClosing(pending.queue.slice(1));
          return;
        }
        answering = true;
        try {
          if (held) {
            // It says itself why it did not save; the tab then stays.
            if (await held.save()) continueClosing(get().pendingClose?.queue ?? []);
            else finishClose(false);
            return;
          }
          let result = await save(id);
          // A save already running (Ctrl+S just before): wait for it, then save what is left.
          if (result === "busy") {
            await get().whenSaved();
            result = await save(get().pendingClose?.queue[0] ?? id);
          }
          if (result === "saved" || result === "unchanged")
            continueClosing(get().pendingClose?.queue ?? []);
          else if (result !== "needsPath" && result !== "busy") finishClose(false); // keep the tab
        } finally {
          answering = false;
        }
      },
      checkDisk: (paths, root) => void diskCheck.check(paths, root),
      recheck: diskCheck.recheck,
      compare(id, on) {
        const doc = find(id);
        if (!doc) return;
        // The comparison shows what the view holds now.
        if (on) flushers.get(D.editorKey(doc))?.();
        apply(D.setCompare(model(), id, on));
        if (!on) set({ focusRequest: get().activeId });
      },
      dismissSaveError(id) {
        apply(D.saveFailed(model(), id, null));
        // The banner's button is gone: the document takes the focus.
        set({ focusRequest: get().activeId });
      },
      discardMine: (id) => {
        const doc = find(id);
        if (doc) diskCheck.applySync(doc.uid, D.discardMine);
      },
      setFlusher(key, flush) {
        if (flush) flushers.set(key, flush);
        else flushers.delete(key);
      },
      flushEdits() {
        for (const flush of [...flushers.values()]) flush();
      },
      async whenSaved() {
        while (saving.size + queued.size > 0)
          await Promise.all([...saving.values(), ...queued.values()]).catch(() => undefined);
      },
      async overwriteDisk(id) {
        const doc = find(id);
        if (!doc || doc.path === null || doc.sync.kind !== "conflict") return "unchanged";
        const key = D.editorKey(doc);
        if (saving.has(key)) return "busy";
        const seen = doc.sync.disk.kind === "text" ? doc.sync.disk.baseline : null;
        return running(key, write(doc, true, false, seen));
      },
      pathMoved(from, to, root = "project") {
        apply(D.pathMoved(model(), from, to, root));
        // A rename across types (text ↔ image) reads the file again.
        for (const d of get().docs) {
          if (D.isFileWithin(d, to, root)) reloadIfNeeded(d.id);
        }
        // A project file's id is its path; an AI workspace file's id is its path behind a prefix.
        const pending = get().pendingClose;
        if (pending) {
          const prefix = D.fileDocId("", root);
          const follow = (id: string) =>
            root === "project"
              ? D.movedPath(id, from, to)
              : id.startsWith(prefix)
                ? prefix + D.movedPath(id.slice(prefix.length), from, to)
                : id;
          set({ pendingClose: { queue: pending.queue.map(follow) } });
        }
      },
    };
  });
}
