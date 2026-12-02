// Drafts of unsaved documents for crash recovery (J12, D-144), opt-in through `documents.keepDrafts` (off by
// default). One keeper per open project follows its documents store:
// - while the setting is on, each document with unsaved changes (untitled ones too) is written as a draft
//   DRAFT_DELAY_MS after its last change, and at once when the session ends (`flush`);
// - a draft is deleted when its document is saved, its changes are discarded or undone, its tab closes, or a close
//   without saving is confirmed (`discardWritten`); renaming a file moves its draft to the new key;
// - when the project opens, the drafts it finds from an earlier session (a crash, a session end) are offered in a card
//   (`recovery`): Restore opens the document with the draft as unsaved changes — the file itself is never written —
//   and says when the file changed on disk since the draft was made; Discard deletes the draft. A document of this
//   session with the key of a draft still offered (a new Untitled-1, the same file) never writes over that draft: it
//   is set aside under a key of its own first (`setAside`, review B PR-B-01).
// The backend keeps drafts in Kodare's private state folder (0700 / 0600, never through a link: src-tauri/src/drafts.rs).
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { Draft } from "../ipc/types";
import * as D from "./documents";
import type { DocumentsStoreApi } from "./documentsStore";
import type { NoticeLevel } from "./notices";

/** A draft is written this long after the last change of its document. */
export const DRAFT_DELAY_MS = 2000;
/** Larger texts are not kept as drafts (the backend limits the bytes; a UTF-16 unit is at most 3). */
export const DRAFT_MAX_CHARS = Math.floor((10 * 1024 * 1024) / 3);
/** How long a Restore waits for its file to be read. */
const LOAD_WAIT_MS = 30_000;

export interface DraftServices {
  write(projectId: string, draft: Draft): Promise<void>;
  list(projectId: string): Promise<Draft[]>;
  remove(projectId: string, key: string): Promise<void>;
}

export interface DraftsState {
  /** Drafts from an earlier session, waiting for Restore or Discard (oldest first). */
  recovery: Draft[];
  /** Opens the draft's document with the draft as unsaved changes. */
  restore(key: string): Promise<void>;
  /** Deletes the draft. */
  discard(key: string): Promise<void>;
}

export type DraftsStoreApi = StoreApi<DraftsState>;

export interface DraftKeeper {
  readonly store: DraftsStoreApi;
  /** The setting changed (off: nothing more is written; the caller deletes what is on disk). */
  setEnabled(on: boolean): void;
  /** Writes every pending draft now (the session ends); resolves when written. */
  flush(): Promise<void>;
  /** A close without saving was confirmed: the drafts this session wrote are deleted, and no more are written. */
  discardWritten(): Promise<void>;
  /** Reads the project's drafts and offers those that are not this session's own. */
  offer(): Promise<void>;
  dispose(): void;
}

/** The draft key of a document: its root and path, or the untitled document's title; null for views. */
export function draftKey(d: D.Doc): string | null {
  if (d.kind === "untitled") return `untitled:${d.title}`;
  if (d.kind === "file" && d.path !== null) return `file:${d.root}:${d.path}`;
  return null;
}

/** Whether `d` holds text a draft keeps: unsaved, editable and not too large. */
function drafted(d: D.Doc): boolean {
  return (
    d.kind !== "view" &&
    D.holdsUnsaved(d) &&
    D.isEditableText(d) &&
    D.currentText(d).length <= DRAFT_MAX_CHARS
  );
}

/**
 * How many of `docs` hold unsaved text that no draft keeps (with drafts off, every one): what a session end loses
 * (T-INV-16).
 */
export function unkeptCount(docs: readonly D.Doc[], enabled: boolean): number {
  return docs.filter((d) => d.kind !== "view" && D.holdsUnsaved(d) && !(enabled && drafted(d)))
    .length;
}

export function createDraftKeeper(options: {
  projectId: string;
  docs: DocumentsStoreApi;
  services: DraftServices;
  enabled: boolean;
  notify(text: string, level?: NoticeLevel): void;
  delayMs?: number;
}): DraftKeeper {
  const { projectId, docs, services, notify } = options;
  const delay = options.delayMs ?? DRAFT_DELAY_MS;
  let enabled = options.enabled;
  let stopped = false;
  /** Key → the text last written (or restored) for it: the drafts on disk that this session owns. */
  const written = new Map<string, string>();
  /** Keys whose document changed since their draft was written. */
  const dirty = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Writes and deletes run one after another, in order. */
  let queue: Promise<void> = Promise.resolve();
  let failed = false;

  const enqueue = (op: () => Promise<void>) => {
    queue = queue.then(op).catch(() => undefined);
    return queue;
  };
  const remove = (key: string) =>
    enqueue(() =>
      services.remove(projectId, key).catch((e: unknown) => {
        notify(`Could not delete the draft of a document: ${toIpcError(e).message}`);
      }),
    );

  /** The drafts of an earlier session still offered in the card (set once `store` exists). */
  let offered: { get(): Draft[]; set(list: Draft[]): void } = {
    get: () => [],
    set: () => undefined,
  };

  /**
   * Before this session writes a key whose draft of an earlier session is still offered (a new Untitled-1, the same
   * file edited before the card was answered), that draft is set aside under a key no document has
   * (`earlier:<time>:<key>`) and the card's entry follows it: neither text is lost. False when setting it aside
   * failed: then this session's text is not written over it.
   */
  const setAside = async (key: string): Promise<boolean> => {
    const old = offered.get().find((d) => d.key === key);
    if (!old) return true;
    const aside: Draft = { ...old, key: `earlier:${old.savedMs}:${old.key}` };
    try {
      await services.write(projectId, aside);
    } catch {
      return false;
    }
    offered.set(offered.get().map((d) => (d.key === key ? aside : d)));
    return true;
  };

  /** The documents that hold a draft's text now, by key. */
  const current = () => {
    const now = new Map<string, D.Doc>();
    for (const d of docs.getState().docs) {
      const key = draftKey(d);
      if (key !== null && drafted(d)) now.set(key, d);
    }
    return now;
  };

  const writeDirty = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!enabled || stopped) return queue;
    const now = current();
    for (const key of [...dirty]) {
      dirty.delete(key);
      const doc = now.get(key);
      if (!doc) continue;
      const text = D.currentText(doc);
      if (written.get(key) === text) continue;
      written.set(key, text);
      const draft: Draft = {
        key,
        kind: doc.kind === "untitled" ? "untitled" : "file",
        path: doc.kind === "untitled" ? null : doc.path,
        root: doc.kind === "untitled" ? null : doc.root,
        title: doc.title,
        text,
        baseline: doc.sync.kind === "deleted" ? null : doc.baseline,
        savedMs: 0,
      };
      const fail = (message: string) => {
        // Written again with the next change; said once per run of failures.
        if (written.get(key) === text) written.delete(key);
        if (!failed) notify(`Could not keep a draft of ${doc.title}: ${message}`, "error");
        failed = true;
      };
      void enqueue(async () => {
        if (!(await setAside(key))) {
          fail("its draft from an earlier session could not be set aside");
          return;
        }
        await services.write(projectId, draft).then(
          () => {
            failed = false;
          },
          (e: unknown) => fail(toIpcError(e).message),
        );
      });
    }
    return queue;
  };

  /** Follows the documents: drafts of documents no longer unsaved are deleted; changed ones are written later. */
  const follow = () => {
    if (stopped) return;
    const now = current();
    for (const key of [...written.keys()]) {
      if (now.has(key)) continue;
      written.delete(key);
      dirty.delete(key);
      void remove(key);
    }
    if (!enabled) return;
    let changed = false;
    for (const [key, doc] of now) {
      if (written.get(key) === D.currentText(doc)) continue;
      dirty.add(key);
      changed = true;
    }
    if (changed) {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => void writeDirty(), delay);
    }
  };
  const unsubscribe = docs.subscribe((now, before) => {
    if (now.docs !== before.docs) follow();
  });

  /** The document `id` once it is read (undefined: closed, or not read in time). */
  const whenLoaded = (id: string) =>
    new Promise<D.Doc | undefined>((resolve) => {
      const check = () => {
        const doc = docs.getState().docs.find((d) => d.id === id);
        if (!doc || doc.load.status !== "loading") {
          stop();
          resolve(doc);
          return true;
        }
        return false;
      };
      let unsub: (() => void) | null = null;
      const limit = setTimeout(() => {
        stop();
        resolve(undefined);
      }, LOAD_WAIT_MS);
      const stop = () => {
        clearTimeout(limit);
        unsub?.();
      };
      if (!check()) unsub = docs.subscribe(() => void check());
    });

  /** A draft whose file cannot take it is restored into a new untitled document, so its text is not lost. */
  const restoreUntitled = (draft: Draft, why: string | null) => {
    const state = docs.getState();
    state.newUntitled();
    const id = docs.getState().activeId;
    const doc = docs.getState().docs.find((d) => d.id === id);
    if (!id || !doc) return;
    // The draft belongs to the new document from now on: kept under its key (the new title) while drafts are on.
    const key = draftKey(doc);
    docs.getState().edit(id, draft.text);
    if (key !== draft.key) {
      void remove(draft.key);
      // A draft this session wrote under that key just before went with it: written again.
      if (written.delete(draft.key)) follow();
    }
    notify(
      why === null
        ? `Restored ${draft.title} as ${doc.title} with unsaved changes.`
        : `${why}; its draft is restored in ${doc.title} as unsaved changes.`,
    );
  };

  const store = createStore<DraftsState>()((set, get) => ({
    recovery: [],
    async discard(key) {
      if (!get().recovery.some((d) => d.key === key)) return;
      set({ recovery: get().recovery.filter((d) => d.key !== key) });
      const done = remove(key);
      // This session's draft under the same key, if one was written just now, went with it: written again.
      written.delete(key);
      follow();
      await done;
    },
    async restore(key) {
      const draft = get().recovery.find((d) => d.key === key);
      if (!draft) return;
      set({ recovery: get().recovery.filter((d) => d.key !== key) });
      if (draft.kind === "untitled" || draft.path === null) {
        restoreUntitled(draft, null);
        return;
      }
      const root = draft.root ?? "project";
      const id = D.fileDocId(draft.path, root);
      // Keystrokes in an open tab of the file are handed over first: unsaved work there is never replaced.
      docs.getState().flushEdits();
      const open = docs.getState().docs.find((d) => d.id === id);
      if (open && D.isDirty(open)) {
        set({ recovery: [...get().recovery, draft] });
        notify(
          `${draft.title} has unsaved changes already; save or discard them first, then restore the draft.`,
        );
        return;
      }
      docs.getState().open(draft.path, { root, preview: false, here: true });
      const doc = await whenLoaded(id);
      if (!doc || doc.load.status !== "loaded" || !D.isEditableText(doc)) {
        const why =
          doc?.load.status === "error"
            ? `${draft.title} could not be opened (${doc.load.message})`
            : `${draft.title} cannot be edited as text now`;
        // A tab opened only for this that shows an error is closed again.
        if (!open && doc?.load.status === "error") docs.getState().closeAnswered(doc.id);
        restoreUntitled(draft, why);
        return;
      }
      if (D.isDirty(doc)) {
        set({ recovery: [...get().recovery, draft] });
        notify(`${draft.title} has unsaved changes now; the draft is kept.`);
        return;
      }
      // The draft is this session's own from now on: deleted when the document is saved or its changes discarded.
      written.set(key, draft.text);
      docs.getState().activate(doc.id);
      docs.getState().edit(doc.id, draft.text);
      const changedOnDisk =
        draft.baseline === null ||
        doc.baseline === null ||
        doc.baseline.sha256 !== draft.baseline.sha256 ||
        doc.baseline.size !== draft.baseline.size;
      const after = docs.getState().docs.find((d) => d.id === doc.id);
      if (after && !D.isDirty(after)) {
        notify(
          `The draft of ${draft.title} is the same as the file on disk; nothing to restore.`,
          "info",
        );
        return;
      }
      // The file changed since: the comparison with the disk opens, to check before saving (T-INV-65, DOC-17).
      if (changedOnDisk) docs.getState().compare(doc.id, true);
      notify(
        changedOnDisk
          ? `Restored the draft of ${draft.title} as unsaved changes. The file changed on disk since the draft was ` +
              "made: the comparison shows the difference; check it before you save, as Save replaces what is on disk now."
          : `Restored the draft of ${draft.title} as unsaved changes; Save writes it.`,
      );
    },
  }));
  offered = {
    get: () => store.getState().recovery,
    set: (recovery) => store.setState({ recovery }),
  };

  // Documents unsaved before the keeper started (none, normally) are drafted too.
  follow();

  return {
    store,
    setEnabled(on) {
      if (on === enabled) return;
      enabled = on;
      if (!on) {
        // The caller deletes every draft on disk; what this session wrote is gone with them.
        if (timer !== null) clearTimeout(timer);
        timer = null;
        dirty.clear();
        written.clear();
        store.setState({ recovery: [] });
        return;
      }
      follow();
    },
    flush: () => {
      // Every unsaved document now, not only those changed since the last timer.
      if (enabled && !stopped) for (const key of current().keys()) dirty.add(key);
      return writeDirty();
    },
    async discardWritten() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      dirty.clear();
      stopped = true;
      const keys = [...written.keys()];
      written.clear();
      await Promise.all(keys.map((key) => remove(key)));
    },
    async offer() {
      let found: Draft[];
      try {
        found = await services.list(projectId);
      } catch (e) {
        notify(`Could not read the drafts of unsaved documents: ${toIpcError(e).message}`);
        return;
      }
      if (stopped) return;
      const known = new Set([...written.keys(), ...current().keys()]);
      const offered = new Set(store.getState().recovery.map((d) => d.key));
      const fresh = found.filter((d) => !known.has(d.key) && !offered.has(d.key));
      if (fresh.length > 0) store.setState({ recovery: [...store.getState().recovery, ...fresh] });
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      unsubscribe();
    },
  };
}
