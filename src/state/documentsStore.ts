// Documents store (T-M3-07): one store per open project around the pure model in ./documents, with the effects —
// reading files, saving (baseline-checked, ADR-0004), and the Save / Discard / Cancel flow for dirty tabs
// (REQ-DOC-05, AC-M3-17, -43). Views and the save dialog are in src/ui/documents/. A file tab reads and writes under
// its own root (D-114, T-M5-02): the project's, or the AI workspace outside it.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Ipc } from "../ipc/commands";
import { reasonAbout, toIpcError } from "../ipc/errors";
import type { Baseline, EditorConfig, RootKind, TextMode } from "../ipc/types";
import * as D from "./documents";
import { exactPath, isWithin } from "./wirePath";
import { applyEditorConfig } from "./whitespace";
import type { NoticeLevel } from "./notices";

/** A close waiting for the user's answer: `queue` holds the tabs still to close, the first one is being asked about. */
export interface PendingClose {
  queue: string[];
}

export type SaveResult = "saved" | "unchanged" | "busy" | "conflict" | "needsPath" | "failed";
/**
 * A save stopped because the backup of the file it replaces could not be made (J15, D-144): nothing was written. The
 * panel asks whether to save once without a backup; `force` repeats an overwrite the user had already confirmed.
 */
export interface BackupFailure {
  /** The tab, followed by its uid (a rename meanwhile keeps the question). */
  uid: number;
  title: string;
  /** The backend's reason. */
  message: string;
  force: boolean;
  /**
   * With `force`: the version on disk the user chose to overwrite (the conflict's). Save without backup overwrites
   * only that version: a newer one written meanwhile is a conflict again, never overwritten unseen (review B PR-B-03).
   */
  overwrites?: Baseline | null;
}

/**
 * The tabs a disk check read (by uid): true when the file was read or found gone, false when it could not be read
 * (the notice says why). A tab already being read is not in it (it is read again after that read).
 */
export type Checked = ReadonlyMap<number, boolean>;

/** `failed`: why, shown in the save dialog (T-M4-07). */
export type SaveAsResult = "saved" | "exists" | "openDirty" | { failed: string };

/**
 * A closed tab that "Reopen the last closed tab" can bring back (T-INV-64, DOC-11): a file with its mode, scroll line and
 * tree state, or a view of Kodare's own (not Settings). Kept per project for this session, the newest last.
 */
export type ClosedTab =
  | {
      kind: "file";
      path: string;
      root: RootKind;
      mode: D.DocMode;
      scrollTop: number;
      tree: D.TreeState | null;
    }
  | { kind: "view"; view: D.ViewId };

/** The options of `open` that say how a file tab opens (what an open request carries to the other place). */
export interface OpenOptions {
  goto?: D.GoTo;
  mode?: D.DocMode;
  preview?: boolean;
  root?: RootKind;
  /** A heading for the Markdown preview to show (`other.md#usage`, T-INV-66). */
  anchor?: string;
}

/**
 * What an open asks for (TASK-000090): a file tab, or a view of Kodare's own. A store with `route` asks it before it
 * opens a new tab: the Documents panel sends it to the Documents window (where the document is, or where the setting
 * says files go), and the window to the panel where the document is open already.
 */
export type OpenTarget =
  { kind: "file"; path: string; options: OpenOptions } | { kind: "view"; view: D.ViewId };

/** The tab id an open target would have. */
export const targetId = (t: OpenTarget): string =>
  t.kind === "file" ? D.fileDocId(t.path, t.options.root) : D.viewTabId(t.view);

/** How many closed tabs are remembered per project. */
export const CLOSED_MAX = 20;

export interface DocumentsStore extends D.DocumentsModel {
  pendingClose: PendingClose | null;
  /** The tabs closed in this session, the newest last (T-INV-64). */
  closedTabs: readonly ClosedTab[];
  /** Reopens the last closed tab that is not open again; false when there is none. */
  reopenClosed(): boolean;
  /** Moves tab `id` to place `to` of the tab row (T-INV-64, DOC-11). */
  move(id: string, to: number): void;
  /** Tab `id`'s view takes the keyboard focus (a keyboard tab switch, T-INV-64). */
  requestFocus(id: string): void;
  /**
   * A document waiting for the save dialog: an untitled one (Ctrl+S, or Save in the close question), or a file tab's
   * "Save as…" (T-INV-65, DOC-16).
   */
  saveAs: string | null;
  /** A document whose view should take the keyboard focus (new document, after a dialog) (F-T-M3-07-09). */
  focusRequest: string | null;
  /** A save whose backup failed, waiting for "Save without backup" / Cancel (J15); one at a time. */
  backupFailed: BackupFailure | null;
  /** The user confirmed: saves that document once without a backup (J15). Not a setting: the next save backs up. */
  saveWithoutBackup(): Promise<SaveResult>;
  /** The user cancelled: the document keeps its unsaved changes. */
  dismissBackupFailed(): void;
  /**
   * Opens a file tab; `defer` reads it only when it first becomes the active tab (restored tabs, F-T-M3-13-06).
   * `preview`: true opens it as the preview tab (replacing the current one), false keeps it (pins a preview tab);
   * unset leaves an open tab as it is and opens a normal tab (REQ-DOC-18). `root`: the root `path` is relative to
   * (absent = the project, D-114).
   */
  open(
    path: string,
    options?: OpenOptions & {
      defer?: boolean;
      /** Opens it in this store whatever `route` would say (a restore, a draft, a request the other place sent). */
      here?: boolean;
    },
  ): void;
  /** A preview tab becomes a normal tab (a double click on it, REQ-DOC-18). */
  pin(id: string): void;
  newUntitled(): void;
  /** Opens (or activates) a view of Kodare's own as a tab (Settings, T-M9-06); `here` as `open`'s. */
  openView(view: D.ViewId, here?: boolean): void;
  /**
   * The tab to hand over to the other place (TASK-000090: "Move to window" / "Move to panel"), with the keystrokes its
   * view still holds: null when it cannot move (Settings, a decision, a task) or a save of it is running.
   */
  handOver(id: string): D.Doc | null;
  /** The tab went to the other place: it closes without a question and is not offered by "Reopen". */
  release(id: string): void;
  /**
   * A tab handed over from the other place joins this row as it was (unsaved changes, baseline, disk state), is read
   * if it was still loading and checked against the disk if not; resolves to its id here. A tab of the same file with
   * unsaved changes here is kept, and the incoming text opens as a new untitled document instead.
   */
  adopt(doc: D.Doc): string;
  /** The right panel's "Documents" tab (D-095): leaves Settings for `prefer`, else the right-most document. */
  showDocuments(prefer: string | null): void;
  activate(id: string): void;
  setMode(id: string, mode: D.DocMode): void;
  setScroll(id: string, scrollTop: number): void;
  /** The tree view's expanded nodes and first row (REQ-DOC-19). */
  setTree(id: string, tree: D.TreeState): void;
  edit(id: string, text: string): void;
  gotoDone(id: string): void;
  /** The preview has shown (or not found) the pending heading of `open(…, { anchor })` (T-INV-66). */
  anchorDone(id: string): void;
  focusDone(): void;
  /** Saves a dirty file tab; an untitled one opens the save dialog instead. */
  save(id: string): Promise<SaveResult>;
  /**
   * Saves the tabs `ids` that hold unsaved work (F-M4-A-05), one after another, with one set of rules for the tab
   * menu's Save all and the close questions: a tab deleted on disk is written again; a tab already being saved (Ctrl+S
   * just before) is saved once that save is done ("busy" only if it is still running then); an untitled tab is not
   * saved here ("needsPath": the caller opens its save dialog); a tab no longer open or with nothing to save is
   * "unchanged". A failed or conflicting save says so (the store's notice) and the rest are still saved.
   */
  saveMany(ids: readonly string[]): Promise<Map<string, SaveResult>>;
  /**
   * "Save as…" (T-INV-65, DOC-16): opens the save dialog for an untitled document or a file tab whose text can be
   * edited; false (nothing opens) for anything else.
   */
  requestSaveAs(id: string): boolean;
  /**
   * The save dialog's answer: create `path` in the project (never overwriting) with the document's text; the tab then
   * shows that file. A file tab's old file stays as it is on disk.
   */
  saveAsPath(id: string, path: string): Promise<SaveAsResult>;
  cancelSaveAs(): void;
  /**
   * Closes tabs; dirty ones are asked about first, one at a time. Resolves true when all of them closed, false when
   * the user cancelled (or a save failed) (F-T-M3-07-01).
   */
  requestClose(ids: string[]): Promise<boolean>;
  /** Closes a tab without asking: the caller asked already (the "deleted on disk" banner's Close, F-M4-R-07). */
  closeAnswered(id: string): void;
  /** The answer for the first tab of the pending close. */
  answerClose(answer: "save" | "discard" | "cancel"): Promise<void>;
  /** `from` (under `root`, absent = the project) was renamed or moved to `to`: its tabs follow. */
  pathMoved(from: string, to: string, root?: RootKind): void;
  /** File sync (T-M4-04): the watcher reported these paths (under `root`, absent = the project); their open tabs read
   * the file again. */
  checkDisk(paths: readonly string[], root?: RootKind): void;
  /**
   * Re-checks open file tabs against the disk (`ids`, or every one) as the watcher would (T-INV-65, DOC-28): a clean tab
   * takes a changed file, a tab with unsaved changes gets the conflict banner, a deleted file its banner. For when
   * watching fails: the Explorer's Refresh and the tab menu's "Reload from disk".
   */
  recheck(ids?: readonly string[]): Promise<Checked>;
  /** Shows or ends the comparison of the file on disk with the tab's text (T-INV-65, DOC-17). */
  compare(id: string, on: boolean): void;
  /** The failed-save banner of a tab was dismissed (T-INV-65). */
  dismissSaveError(id: string): void;
  /** Conflict: show the disk version read-only (or back to mine). */
  viewDisk(id: string, viewing: boolean): void;
  /** Conflict: write my version over the disk version (the caller has asked the user). */
  overwriteDisk(id: string): Promise<SaveResult>;
  /** Conflict: drop my edits and take the disk version (the caller has asked the user). */
  discardMine(id: string): void;
  /**
   * The view of editor `key` registers how to hand over text it has not passed on yet (large documents pass edits on
   * after a delay); a reload from disk asks first, so those keystrokes are not lost (F-T-M4-04-09). Null unregisters.
   */
  setFlusher(key: string, flush: (() => void) | null): void;
  /** Hands every view's pending keystrokes to the store (before the close questions take their list, F-T-M4-06-08). */
  flushEdits(): void;
  /** Resolves when no save is running (the close questions wait for one, F-T-M4-06-03). */
  whenSaved(): Promise<void>;
}

export type DocumentsStoreApi = StoreApi<DocumentsStore>;

/**
 * Unsaved work a view tab holds outside the store (T-TASK-g: a task document's edits): closing the tab asks about it
 * like a dirty file — Save (`save`: true when saved; it says itself why not) / Discard (`discard`) / Cancel.
 */
export interface ViewUnsaved {
  save(): Promise<boolean>;
  discard(): void;
}

export interface DocumentsStoreOptions {
  /** A file was created by a save (the Explorer shows it, AC-M3-43). */
  onCreated?(path: string): void;
  /** The unsaved work a view tab holds (a task document's edits), or null when it holds none. */
  viewUnsaved?(doc: D.Doc): ViewUnsaved | null;
  /** The mode a new tab of a plain text or code file opens in (`documents.defaultMode`, T-INV-73); View without it. */
  textMode?(): TextMode;
  /**
   * Asked before a new tab opens (TASK-000090): true when the other place takes the open (the Documents window, or the
   * panel where the document is already); then nothing opens here.
   */
  route?(target: OpenTarget): boolean;
  /**
   * What the project's `.editorconfig` says about the file at `path` (T-INV-77, D-285), read before every save: its
   * whitespace rules are applied to the text written (whitespace.ts). Without it, or when it fails, the text is
   * written as typed.
   */
  editorConfig?(path: string, root: RootKind): Promise<EditorConfig | null>;
}

/** What reopening tab `d` needs, or null for tabs that are not reopened: untitled documents (their text is gone with
 * the question that discarded it), Settings (the panel's own tab), a file deleted on disk. */
function closedEntry(d: D.Doc): ClosedTab | null {
  if (d.kind === "view") {
    const view = D.viewOf(d);
    return view === null || view === "settings" ? null : { kind: "view", view };
  }
  if (d.kind !== "file" || d.path === null || d.sync.kind === "deleted") return null;
  return {
    kind: "file",
    path: d.path,
    root: d.root,
    mode: d.mode,
    scrollTop: d.scrollTop,
    tree: d.tree,
  };
}

export function createDocumentsStore(
  projectId: string,
  ipc: Pick<Ipc, "fsReadFile" | "fsWriteFile">,
  notify: (text: string, level?: NoticeLevel) => void,
  options: DocumentsStoreOptions = {},
): DocumentsStoreApi {
  let nextToken = 1;
  const saving = new Map<string, Promise<SaveResult>>();
  let answering = false;
  let closeDone: ((closed: boolean) => void) | null = null;
  /** Read tokens of tabs not read yet (deferred until they are first active). */
  const deferred = new Set<number>();
  let suppressRead = false;

  return createStore<DocumentsStore>()((set, get) => {
    const model = (): D.DocumentsModel => ({ docs: get().docs, activeId: get().activeId });
    /** Reads tab `id` if its read was deferred. */
    const readIfDeferred = (id: string | null) => {
      const doc = id === null ? undefined : find(id);
      if (doc?.load.status === "loading" && deferred.delete(doc.loadToken))
        read(doc, doc.loadToken);
    };
    const apply = (m: D.DocumentsModel) => {
      const switched = m.activeId !== get().activeId;
      if (m.docs !== get().docs || switched) set({ docs: m.docs, activeId: m.activeId });
      // A deferred tab is read when it becomes the active one; tabs closed before that are forgotten (F-M3-Q-06).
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

    /** The unsaved work of a view tab held outside the store (a task document's edits, T-TASK-g). */
    const viewUnsaved = (doc: D.Doc | undefined): ViewUnsaved | null =>
      doc?.kind === "view" ? (options.viewUnsaved?.(doc) ?? null) : null;

    /** Closes tab `id`, remembered for "Reopen the last closed tab" (T-INV-64). */
    const closeTab = (id: string) => {
      const doc = find(id);
      if (!doc) return;
      const entry = closedEntry(doc);
      apply(D.close(model(), id));
      if (entry) {
        const same = (c: ClosedTab) =>
          c.kind === "file" && entry.kind === "file"
            ? c.path === entry.path && c.root === entry.root
            : c.kind === "view" && entry.kind === "view" && c.view === entry.view;
        set({
          closedTabs: [...get().closedTabs.filter((c) => !same(c)), entry].slice(-CLOSED_MAX),
        });
      }
    };

    /** Closes the queued tabs in order and stops at the next dirty one to ask about it. */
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

    /**
     * `text` as it is written to `path`: with the whitespace rules of the project's `.editorconfig` (T-INV-77,
     * DEC-000015 `formatting`: only what it asks for, only on save). A failed lookup never stops a save: the text is
     * written as typed. Only called with `options.editorConfig` (without it the write starts at once, as before).
     */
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

    const save = async (id: string): Promise<SaveResult> => {
      const doc = find(id);
      if (!doc) return "failed";
      // A view saves its own way (Settings: its Save button).
      if (doc.kind === "view") return "unchanged";
      if (doc.kind === "untitled" || doc.path === null) {
        set({ saveAs: id });
        return "needsPath";
      }
      // Only dirty, editable text is written (F-T-M3-07-10); one save per tab at a time (F-T-M3-07-03).
      // A file deleted on disk is written even without edits: Save recreates it (AC-M4-06).
      if ((!D.isDirty(doc) && doc.sync.kind !== "deleted") || !D.isEditableText(doc))
        return "unchanged";
      // The tab is followed by its uid, which survives a rename during the save (F-M3-Q-06, F-T-M4-01-01).
      const key = D.editorKey(doc);
      if (saving.has(key)) return "busy";
      const run = write(doc, id);
      saving.set(key, run);
      try {
        return await run;
      } finally {
        saving.delete(key);
      }
    };
    const write = async (
      doc: D.Doc,
      id: string,
      force = false,
      noBackup = false,
      overwrites: Baseline | null = null,
    ): Promise<SaveResult> => {
      const typed = D.currentText(doc);
      const current = () => get().docs.find((d) => d.uid === doc.uid) ?? find(id);
      // A conflict blocks Save until the user chooses (AC-M4-04); a deleted file is recreated (AC-M4-06). `overwrites`:
      // the user chose to overwrite that version on disk (and only that one).
      if (doc.sync.kind === "conflict" && !force && overwrites === null) {
        notify(
          `${doc.title} changed on disk: choose to overwrite it or to discard your changes first`,
        );
        return "conflict";
      }
      const expected = overwrites ?? (doc.sync.kind === "deleted" ? null : doc.baseline);
      try {
        // The tab then holds what was written: the editor shows the trimmed text (T-INV-77).
        const text = options.editorConfig
          ? await forDisk(options.editorConfig, doc.path!, doc.root, typed)
          : typed;
        const outcome = noBackup
          ? await ipc.fsWriteFile(projectId, doc.path!, text, expected, force, doc.root, true)
          : await ipc.fsWriteFile(
              projectId,
              doc.path!,
              text,
              expected,
              force,
              ...D.rootArg(doc.root),
            );
        if (outcome.kind === "conflict") {
          // Changed on disk since it was read (AC-M4-05): nothing is overwritten; the tab shows the conflict.
          checkDisk([doc.path!], doc.root);
          return "conflict";
        }
        const now = current();
        // A check started before this save would compare with the old baseline (F-T-M4-04-03).
        checks.set(doc.uid, nextCheck++);
        if (now) {
          const latest = D.currentText(now);
          apply(D.saved(model(), now.id, text, outcome.baseline));
          // Typing during the save: the newer text stays as an edit on top of what was saved.
          if (latest !== typed) apply(D.edit(model(), now.id, latest));
        }
        return "saved";
      } catch (e) {
        const err = toIpcError(e);
        // No backup, nothing written (J15): the panel asks whether to save once without one. A second failure while
        // one is asked about is only said.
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
        // The reason without the file's path: the notice and the tab name the file (F-T-M4-07-02).
        const reason = reasonAbout(err.message, exactPath(doc.path ?? ""));
        notify(`Could not save ${doc.title}: ${reason}`, "error");
        // The tab says so too, with "Save as…" to put the text elsewhere (T-INV-65, DOC-16).
        const failed = current();
        if (failed) apply(D.saveFailed(model(), failed.id, reason));
        return "failed";
      }
    };

    // File sync (T-M4-04): the newest check per tab wins; a reload is shown for about 2 s, from the latest reload.
    const checks = new Map<number, number>();
    let nextCheck = 1;
    // One disk read per tab at a time, and at most one more after it: a file that keeps changing (a growing log) is
    // not read in full for every 150 ms batch (F-M4-R-03).
    const reading = new Set<number>();
    const readAgain = new Set<number>();
    // The last check failure said per tab, so a file that stays unreadable is reported once (F-M4-Q-02).
    const checkFailures = new Map<number, string>();
    const RELOADED_MS = 2000;
    const reloadTimers = new Map<number, ReturnType<typeof setTimeout>>();
    const flushers = new Map<string, () => void>();
    const showReloaded = (uid: number) => {
      clearTimeout(reloadTimers.get(uid));
      reloadTimers.set(
        uid,
        setTimeout(() => {
          reloadTimers.delete(uid);
          const still = get().docs.find((d) => d.uid === uid);
          if (still) apply(D.reloadShown(model(), still.id));
        }, RELOADED_MS),
      );
    };
    const applySync = (
      uid: number,
      next: (m: D.DocumentsModel, id: string) => D.DocumentsModel,
    ) => {
      const now = get().docs.find((d) => d.uid === uid);
      if (!now) return;
      const before = now.sync.kind;
      apply(next(model(), now.id));
      const after = get().docs.find((d) => d.uid === uid);
      if (after?.sync.kind === "reloaded" && (before !== "reloaded" || after !== now))
        showReloaded(uid);
    };
    const checkDisk = (paths: readonly string[], root: RootKind = "project"): Promise<Checked> => {
      const reads: Promise<Checked>[] = [];
      for (const doc of get().docs) {
        if (doc.kind !== "file" || doc.path === null || doc.root !== root) continue;
        // A reported folder (moved away, deleted) covers the tabs inside it (F-T-M4-04-07).
        if (!paths.some((p) => isWithin(doc.path!, p))) continue;
        if (doc.load.status !== "loaded") continue; // not read yet: it reads when shown
        if (reading.has(doc.uid)) {
          readAgain.add(doc.uid);
          continue;
        }
        reading.add(doc.uid);
        const check = nextCheck++;
        checks.set(doc.uid, check);
        // Renamed or switched between image and text meanwhile: the read is about something else (F-T-M4-04-04).
        const current = () => {
          const now = get().docs.find((d) => d.uid === doc.uid);
          const same =
            now &&
            checks.get(doc.uid) === check &&
            now.path === doc.path &&
            D.readsAsText(now) === D.readsAsText(doc);
          return same ? now : undefined;
        };
        const run = ipc
          .fsReadFile(projectId, doc.path, D.readsAsText(doc), ...D.rootArg(doc.root))
          .then(
            (content): Checked => {
              const now = current();
              if (!now) return new Map();
              checkFailures.delete(doc.uid);
              // Keystrokes the view has not handed over yet become edits first (F-T-M4-04-09).
              flushers.get(D.editorKey(now))?.();
              applySync(doc.uid, (m, id) => D.diskChanged(m, id, content));
              return new Map([[doc.uid, true]]);
            },
            (e: unknown): Checked => {
              const now = current();
              if (!now) return new Map();
              const err = toIpcError(e);
              if (err.kind === "NotFound" || err.kind === "NotADirectory") {
                checkFailures.delete(doc.uid);
                apply(D.diskDeleted(model(), now.id));
                return new Map([[doc.uid, true]]);
              }
              if (checkFailures.get(doc.uid) !== err.kind) {
                // Unreadable now (permissions, an I/O error, too large): the tab keeps what it shows, and says so.
                checkFailures.set(doc.uid, err.kind);
                notify(
                  `Could not check ${now.title} on disk: ${reasonAbout(err.message, exactPath(doc.path ?? ""))}`,
                );
              }
              return new Map([[doc.uid, false]]);
            },
          )
          .finally(() => {
            reading.delete(doc.uid);
            if (!readAgain.delete(doc.uid)) return;
            const now = get().docs.find((d) => d.uid === doc.uid);
            if (now?.kind === "file" && now.path !== null) return checkDisk([now.path], now.root);
          });
        reads.push(run);
      }
      return Promise.all(reads).then((all) => new Map(all.flatMap((m) => [...m])));
    };

    /** Reads a file tab's content for read `token` (an SVG as text in its text modes, D-044). */
    const read = (doc: D.Doc, token: number) => {
      ipc.fsReadFile(projectId, doc.path!, D.readsAsText(doc), ...D.rootArg(doc.root)).then(
        (content) => {
          apply(D.loaded(model(), token, content));
          // The mode may have changed while it was read (F-T-M3-11-02).
          reloadIfNeeded(doc.id);
        },
        (e: unknown) =>
          apply(
            D.loadFailed(model(), token, reasonAbout(toIpcError(e).message, exactPath(doc.path!))),
          ),
      );
    };
    /** After a mode switch: an SVG between Image and its text modes is read again (never with unsaved edits). */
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
      closedTabs: [],
      saveAs: null,
      focusRequest: null,
      backupFailed: null,
      reopenClosed() {
        const open = (c: ClosedTab) =>
          c.kind === "file"
            ? get().docs.some((d) => D.isFileAt(d, c.path, c.root))
            : get().docs.some((d) => d.id === D.viewTabId(c.view));
        const rest = [...get().closedTabs];
        let entry = rest.pop();
        // A closed tab opened again meanwhile is passed over.
        while (entry && open(entry)) entry = rest.pop();
        set({ closedTabs: rest });
        if (!entry) return false;
        if (entry.kind === "view") {
          get().openView(entry.view);
          return true;
        }
        const id = D.fileDocId(entry.path, entry.root);
        get().open(entry.path, { mode: entry.mode, root: entry.root, here: true });
        apply(D.setScroll(model(), id, entry.scrollTop));
        if (entry.tree) apply(D.setTree(model(), id, entry.tree));
        set({ focusRequest: id });
        return true;
      },
      move: (id, to) => apply(D.moveTab(model(), id, to)),
      requestFocus: (id) => set({ focusRequest: id }),
      async saveWithoutBackup() {
        const asked = get().backupFailed;
        if (!asked) return "unchanged";
        set({ backupFailed: null });
        const doc = get().docs.find((d) => d.uid === asked.uid);
        if (!doc || doc.path === null || !D.isEditableText(doc)) return "unchanged";
        const key = D.editorKey(doc);
        if (saving.has(key)) return "busy";
        // One save: the next one makes a backup again. Never forced: a confirmed overwrite goes against the version
        // on disk the user saw (`overwrites`), so a newer one is a conflict again.
        const run = write(
          doc,
          doc.id,
          false,
          true,
          asked.force ? (asked.overwrites ?? null) : null,
        );
        saving.set(key, run);
        try {
          return await run;
        } finally {
          saving.delete(key);
          set({ focusRequest: get().activeId });
        }
      },
      dismissBackupFailed() {
        if (get().backupFailed) set({ backupFailed: null, focusRequest: get().activeId });
      },
      open(path, opts) {
        // A preview about to be replaced hands over keystrokes its view still holds first: an edit keeps the tab
        // (F-T-M4-10-02).
        const id = D.fileDocId(path, opts?.root);
        // Not open here: the other place may take it (TASK-000090).
        if (!opts?.here && !opts?.defer && options.route && !get().docs.some((d) => d.id === id)) {
          const { goto, mode, preview, root, anchor } = opts ?? {};
          const target: OpenOptions = { goto, mode, preview, root, anchor };
          for (const k of Object.keys(target) as (keyof OpenOptions)[])
            if (target[k] === undefined) delete target[k];
          if (options.route({ kind: "file", path, options: target })) return;
        }
        if (opts?.preview) {
          const old = get().docs.find((d) => d.preview && d.id !== id);
          if (old) flushers.get(D.editorKey(old))?.();
        }
        if (get().docs.some((d) => d.id === id)) {
          apply(D.openFile(model(), path, opts));
          reloadIfNeeded(id);
          return;
        }
        const token = nextToken++;
        if (opts?.defer) {
          // Not read now, although the new tab is active for the moment; the next activation reads it.
          deferred.add(token);
          suppressRead = true;
        }
        try {
          apply(D.openFile(model(), path, { ...opts, token, textMode: options.textMode?.() }));
        } finally {
          suppressRead = false;
        }
        if (!opts?.defer) read(find(id)!, token);
      },
      openView(view, here) {
        const open = get().docs.some((d) => d.id === D.viewTabId(view));
        if (!here && !open && options.route?.({ kind: "view", view })) return;
        // No focus request: a view takes no editor focus (nothing would consume it, F-M9-R-11).
        apply(D.openView(model(), view));
      },
      handOver(id) {
        const doc = find(id);
        if (!doc || !D.isMovable(doc) || saving.has(D.editorKey(doc))) return null;
        // What the view still holds is part of the text handed over.
        flushers.get(D.editorKey(doc))?.();
        const now = find(id)!;
        // A pending close question about it ends: the tab is no longer here to ask about.
        return { ...now, compare: false };
      },
      release(id) {
        if (!find(id)) return;
        apply(D.close(model(), id));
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
          else void checkDisk([now.path], now.root);
        }
        set({ focusRequest: id });
        return id;
      },
      newUntitled() {
        apply(D.newUntitled(model()));
        set({ focusRequest: get().activeId });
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
        // Edits undone during a conflict take the disk version: shown as a reload, for its 2 s (F-M4-R-04).
        const before = find(id);
        apply(D.edit(model(), id, text));
        const after = before && get().docs.find((d) => d.uid === before.uid);
        if (after?.sync.kind === "reloaded" && before!.sync.kind !== "reloaded")
          showReloaded(after.uid);
      },
      gotoDone: (id) => apply(D.gotoDone(model(), id)),
      anchorDone: (id) => apply(D.anchorDone(model(), id)),
      focusDone: () => set({ focusRequest: null }),
      save,
      async saveMany(ids) {
        const results = new Map<string, SaveResult>();
        for (const id of ids) {
          const doc = find(id);
          if (!doc || !D.holdsUnsaved(doc)) results.set(id, "unchanged");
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
        // A dirty tab of the same file (deleted on disk meanwhile) is never replaced (F-T-M3-07-05).
        if (D.dirtyTabAt(model(), path, id)) return "openDirty";
        const typed = D.currentText(doc);
        try {
          // The new file's own `.editorconfig` rules (T-INV-77).
          const text = options.editorConfig
            ? await forDisk(options.editorConfig, path, "project", typed)
            : typed;
          // `expected = null`: create only; an existing file is a conflict and stays untouched (D-029).
          const outcome = await ipc.fsWriteFile(projectId, path, text, null, false);
          if (outcome.kind === "conflict") return "exists";
          const latest = D.currentText(find(id) ?? doc);
          // A check of the old file started before this is about another file now (F-T-M4-04-03).
          checks.set(doc.uid, nextCheck++);
          apply(D.bind(model(), id, path, text, outcome.baseline));
          // Typing during the write stays as an edit (F-T-M3-07-11).
          if (latest !== typed) apply(D.edit(model(), D.fileDocId(path), latest));
          set({ saveAs: null, focusRequest: D.fileDocId(path) });
          options.onCreated?.(path);
          // A close that waited for this save continues.
          const pending = get().pendingClose;
          if (pending?.queue[0] === id)
            continueClosing([D.fileDocId(path), ...pending.queue.slice(1)]);
          return "saved";
        } catch (e) {
          // Said in the dialog, which stays open for another folder or name.
          return { failed: toIpcError(e).message };
        }
      },
      cancelSaveAs() {
        // Cancelling the dialog during a close cancels the close too (the document stays).
        set({ saveAs: null, focusRequest: get().activeId });
        if (get().pendingClose) finishClose(false);
      },
      closeAnswered(id) {
        if (!find(id)) return;
        closeTab(id);
        set({ focusRequest: get().activeId });
      },
      requestClose(ids) {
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
            // A view's own save (a task's edits): it says itself why it did not save; the tab then stays.
            if (await held.save()) continueClosing(get().pendingClose?.queue ?? []);
            else finishClose(false);
            return;
          }
          let result = await save(id);
          // A save already running (Ctrl+S just before): wait for it, then save what is left (F-M3-Q-07).
          if (result === "busy") {
            await Promise.all(saving.values());
            result = await save(get().pendingClose?.queue[0] ?? id);
          }
          if (result === "saved" || result === "unchanged")
            continueClosing(get().pendingClose?.queue ?? []);
          else if (result !== "needsPath" && result !== "busy") finishClose(false); // keep the tab
        } finally {
          answering = false;
        }
      },
      checkDisk: (paths, root) => void checkDisk(paths, root),
      async recheck(ids) {
        const docs = get().docs.filter(
          (d) =>
            d.kind === "file" &&
            d.path !== null &&
            d.load.status === "loaded" &&
            (ids === undefined || ids.includes(d.id)),
        );
        for (const d of docs) {
          // Keystrokes the views hold are edits first: a changed file is a conflict, never typed over.
          flushers.get(D.editorKey(d))?.();
          // Asked for: a file that still cannot be read is said again.
          checkFailures.delete(d.uid);
        }
        const results = await Promise.all(
          (["project", "aiWorkspace"] as const).map((root) => {
            const paths = docs.filter((d) => d.root === root).map((d) => d.path!);
            return paths.length > 0 ? checkDisk(paths, root) : Promise.resolve<Checked>(new Map());
          }),
        );
        return new Map(results.flatMap((m) => [...m]));
      },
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
      viewDisk: (id, viewing) => apply(D.viewDisk(model(), id, viewing)),
      discardMine: (id) => {
        const doc = find(id);
        if (doc) applySync(doc.uid, D.discardMine);
      },
      setFlusher(key, flush) {
        if (flush) flushers.set(key, flush);
        else flushers.delete(key);
      },
      flushEdits() {
        for (const flush of [...flushers.values()]) flush();
      },
      async whenSaved() {
        while (saving.size > 0) await Promise.all(saving.values()).catch(() => undefined);
      },
      async overwriteDisk(id) {
        const doc = find(id);
        if (!doc || doc.path === null || doc.sync.kind !== "conflict") return "unchanged";
        const key = D.editorKey(doc);
        if (saving.has(key)) return "busy";
        const run = write(doc, id, true);
        saving.set(key, run);
        try {
          return await run;
        } finally {
          saving.delete(key);
        }
      },
      pathMoved(from, to, root = "project") {
        apply(D.pathMoved(model(), from, to, root));
        // A rename across types (text ↔ image) reads the file again (F-M3-R-03).
        for (const d of get().docs) {
          if (D.isFileWithin(d, to, root)) reloadIfNeeded(d.id);
        }
        // Ids waiting for an answer or a dialog follow too (F-T-M3-07-04). A project file's id is its path; an AI
        // workspace file's id is its path behind a prefix.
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
