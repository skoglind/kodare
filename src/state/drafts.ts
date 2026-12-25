// A document with the key of a draft from an earlier session never writes over it: that draft is set
// aside first, also when the user types before the drafts are offered. Restore never writes the file itself. A draft that still fits its
// open tab comes back without a word; the card asks about the others.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { Ipc } from "../ipc/commands";
import type { Draft, FormWindow } from "../ipc/types";
import * as D from "./documents";
import type { DocumentsStoreApi } from "./documentsStore";
import type { NoticeLevel } from "./notices";

export const DRAFT_DELAY_MS = 2000;
/** Longest wait while the user types on. */
const DRAFT_MAX_DELAY_MS = 10_000;
export const FORMS_KEY = "forms";
/** Before every key of a page in another window. */
const WINDOW_KEYS = "window-";
/** The backend limits the bytes; a UTF-16 unit is at most 3. */
export const DRAFT_MAX_CHARS = Math.floor((10 * 1024 * 1024) / 3);
const LOAD_WAIT_MS = 30_000;

export interface DraftServices {
  write(projectId: string, draft: Draft): Promise<void>;
  list(projectId: string): Promise<Draft[]>;
  remove(projectId: string, key: string): Promise<void>;
}

/**
 * For a keeper in another window. The main window offers the drafts of earlier pages, so this one
 * cannot set them aside: no page, and no opening of the project in it, ever writes under another's
 * keys.
 */
export function windowDrafts(ipc: Pick<Ipc, "draftsWrite" | "draftsDelete">) {
  const part = crypto.randomUUID();
  const keyOf = (key: string) => `${WINDOW_KEYS}${part}-${key}`;
  const services: DraftServices = {
    write: (id, draft) => ipc.draftsWrite(id, { ...draft, key: keyOf(draft.key) }),
    list: () => Promise.resolve([]),
    remove: (id, key) => ipc.draftsDelete(id, keyOf(key)),
  };
  return { keyOf, services };
}

export interface RestoredForms {
  /** The tasks and decisions whose text is here now. */
  ids: readonly string[];
  /** As plain text, what is not: something else is written here for the same item. */
  left: string | null;
}

/** Half-written answers, tasks and comments, as one text; null: none. */
export interface FormSource {
  /** `unasked`: only what closing does not ask about. */
  read(unasked?: boolean): string | null;
  /** What the user has written here meanwhile stays. */
  restore(text: string): RestoredForms;
  subscribe(changed: () => void): () => void;
}

export interface DraftsState {
  recovery: Draft[];
  restore(key: string): Promise<void>;
  discard(key: string): Promise<void>;
}

export type DraftsStoreApi = StoreApi<DraftsState>;

/** What is on disk as a draft with the text it has now. */
export interface Kept {
  /** By document id. */
  documents: ReadonlySet<string>;
  /** The half-written answers, tasks and comments. */
  forms: boolean;
  /** The other windows whose own are, too. */
  windows?: readonly FormWindow[];
}

export const NOTHING_KEPT: Kept = { documents: new Set(), forms: false };

export interface DraftKeeper {
  readonly store: DraftsStoreApi;
  /** The caller deletes what is on disk. */
  setEnabled(on: boolean): void;
  flush(): Promise<void>;
  /** Writes what is unsaved now and says what a close need not ask about. */
  keep(): Promise<Kept>;
  /** At a close: what `keep` last named stays on disk for the next start. */
  leaveKept(): Promise<void>;
  /** At a close: the drafts go with the documents. */
  discardWritten(): Promise<void>;
  /**
   * The document moves to the other window: its draft, written now, stays on disk until the
   * returned call deletes it.
   */
  handOver(docId: string): () => void;
  /** `only`: these keys. Resolves to those found on disk, or null when they could not be read. */
  offer(only?: readonly string[]): Promise<string[] | null>;
  dispose(): void;
}

const formDraft = (text: string): Draft => ({
  key: FORMS_KEY,
  kind: "form",
  path: null,
  root: null,
  title: "half-written answers and comments",
  text,
  baseline: null,
  savedMs: 0,
});

/** Null for views. */
export function draftKey(d: D.Doc): string | null {
  if (d.kind === "untitled") return `untitled:${d.title}`;
  if (d.kind === "file" && d.path !== null) return `file:${d.root}:${d.path}`;
  return null;
}

function drafted(d: D.Doc): boolean {
  return (
    d.kind !== "view" &&
    D.holdsUnsaved(d) &&
    D.isEditableText(d) &&
    D.currentText(d).length <= DRAFT_MAX_CHARS
  );
}

/** With drafts off, every one: what a session end loses. */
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
  forms?: FormSource;
  /** After an untitled document came back. */
  onUntitled?(doc: D.Doc): void;
  /** Another window's half-written text came here; `other`: the document with what did not fit. */
  onForms?(ids: readonly string[], other: D.Doc | null): void;
}): DraftKeeper {
  const { projectId, docs, services, notify, forms } = options;
  const delay = options.delayMs ?? DRAFT_DELAY_MS;
  let enabled = options.enabled;
  let stopped = false;
  /** The drafts on disk that this session owns, with the text last written. */
  const written = new Map<string, string>();
  const dirty = new Set<string>();
  /** The keys `keep` last found on disk. */
  let secured: string[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let writeBy = 0;
  /** Writes and deletes run one after another, in order. */
  let queue: Promise<void> = Promise.resolve();
  let failed = false;

  const enqueue = (op: () => Promise<void>) => {
    queue = queue.then(op).catch(() => undefined);
    return queue;
  };
  const deleteFailed = (e: unknown) =>
    notify(`Could not delete the draft of a document: ${toIpcError(e).message}`);
  const remove = (key: string) =>
    enqueue(() => services.remove(projectId, key).catch(deleteFailed));

  /** Set once `store` exists. */
  let offered: { get(): Draft[]; set(list: Draft[]): void } = {
    get: () => [],
    set: () => undefined,
  };

  /** Not answered when the setting went off: a settings file broken for a moment reads as off too. */
  let unanswered: Draft[] = [];
  let firstOffer = true;
  /** The drafts on disk before this session wrote any: until they are offered nobody else knows them. */
  let earlier: Promise<Draft[]> | null = null;
  const readEarlier = () => {
    earlier ??= services.list(projectId).catch((e: unknown) => {
      earlier = null;
      throw e;
    });
    return earlier;
  };

  /**
   * The earlier session's draft moves to a key no document has (`earlier:<time>:<key>`). False when
   * that failed: then this session's text is not written over it.
   */
  const setAside = async (key: string, text: string): Promise<boolean> => {
    try {
      const early = firstOffer ? await readEarlier() : null;
      const list = early ?? offered.get();
      const old = list.find((d) => d.key === key);
      // The forms' earlier texts are joined with these when they are offered.
      if (!old || (early && key === FORMS_KEY)) return true;
      const aside: Draft = { ...old, key: `earlier:${old.savedMs}:${old.key}` };
      const same = early !== null && old.text === text;
      if (!same) await services.write(projectId, aside);
      const now = list.flatMap((d) => (d.key !== key ? d : same ? [] : aside));
      if (early) earlier = Promise.resolve(now);
      else offered.set(now);
      return true;
    } catch {
      return false;
    }
  };

  const current = () => {
    const now = new Map<string, Draft>();
    for (const doc of docs.getState().docs) {
      const key = draftKey(doc);
      if (key === null || !drafted(doc)) continue;
      const untitled = doc.kind === "untitled";
      now.set(key, {
        key,
        kind: untitled ? "untitled" : "file",
        path: untitled ? null : doc.path,
        root: untitled ? null : doc.root,
        title: doc.title,
        text: D.currentText(doc),
        baseline: doc.sync.kind === "deleted" ? null : D.baselineOf(doc),
        savedMs: 0,
      });
    }
    const text = forms?.read() ?? null;
    if (text !== null && text.length <= DRAFT_MAX_CHARS) now.set(FORMS_KEY, formDraft(text));
    return now;
  };

  const writeDirty = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!enabled || stopped) return queue;
    const now = current();
    for (const key of [...dirty]) {
      dirty.delete(key);
      const draft = now.get(key);
      if (!draft) continue;
      const { text, title } = draft;
      if (written.get(key) === text) continue;
      written.set(key, text);
      const fail = (message: string) => {
        // Written again with the next change; said once per run of failures.
        if (written.get(key) === text) written.delete(key);
        if (!failed) notify(`Could not keep a draft of ${title}: ${message}`, "error");
        failed = true;
      };
      void enqueue(async () => {
        if (!(await setAside(key, text))) {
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
    for (const [key, { text }] of now) {
      if (written.get(key) === text) continue;
      dirty.add(key);
      changed = true;
    }
    if (changed) {
      if (timer === null) writeBy = Date.now() + DRAFT_MAX_DELAY_MS;
      else clearTimeout(timer);
      timer = setTimeout(() => void writeDirty(), Math.min(delay, writeBy - Date.now()));
    }
  };
  const unsubscribeDocs = docs.subscribe((now, before) => {
    if (now.docs !== before.docs) follow();
  });
  const unsubscribeForms = forms?.subscribe(follow);

  const fits = (doc: D.Doc | undefined, draft: Draft): boolean =>
    !!doc &&
    doc.load.status === "loaded" &&
    D.isEditableText(doc) &&
    !D.isDirty(doc) &&
    draft.baseline !== null &&
    D.baselineOf(doc)?.sha256 === draft.baseline.sha256;

  const takeForms = (draft: Draft) => {
    if (!forms) return;
    const { ids, left } = forms.restore(draft.text);
    const other = left === null ? null : docs.getState().addUntitled(1, left);
    follow();
    replaceDraft(draft.key, [FORMS_KEY, ...(other ? [draftKey(other)!] : [])]);
    options.onForms?.(ids, other);
  };

  const ask = (draft: Draft) => {
    if (!stopped) offered.set([...offered.get(), draft]);
  };

  /**
   * Asks about it when it does not come back by itself. At once where nothing has to be read: from
   * then on a write under its key sets it aside.
   */
  const bringBack = (draft: Draft): Promise<void> | void => {
    if (draft.kind === "form") {
      if (draft.key.startsWith(WINDOW_KEYS)) takeForms(draft);
      if (draft.key !== FORMS_KEY) return;
      written.set(draft.key, draft.text);
      forms?.restore(draft.text);
      follow();
      return;
    }
    const tab = () => docs.getState().docs.find((d) => draftKey(d) === draft.key);
    const open = tab();
    if (open && D.isDirty(open) && D.currentText(open) === draft.text) {
      written.set(draft.key, draft.text);
      return;
    }
    if (draft.kind === "untitled") {
      const number = /^Untitled-([1-9]\d{0,5})$/.exec(draft.title)?.[1];
      if (!number || open || draft.key !== `untitled:${draft.title}`) return ask(draft);
      written.set(draft.key, draft.text);
      const doc = docs.getState().addUntitled(Number(number), draft.text);
      options.onUntitled?.(doc);
      return;
    }
    if (!open) return ask(draft);
    let settled = false;
    // In the same turn as the text from disk, which is then never seen.
    const loaded = whenLoaded(open.id, () => {
      settled = true;
      if (stopped || !fits(tab(), draft)) return ask(draft);
      written.set(draft.key, draft.text);
      docs.getState().edit(open.id, draft.text);
      follow();
    });
    docs.getState().read(open.id);
    return loaded.then(() => {
      if (!settled) ask(draft);
    });
  };

  /** Undefined: closed, or not read in time. */
  const whenLoaded = (id: string, first?: () => void) =>
    new Promise<D.Doc | undefined>((resolve) => {
      const check = () => {
        const doc = docs.getState().docs.find((d) => d.id === id);
        if (!doc || doc.load.status !== "loading") {
          stop();
          first?.();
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

  const isHeld = (key: string) =>
    key === FORMS_KEY
      ? (forms?.read() ?? null) !== null
      : docs.getState().docs.some((d) => draftKey(d) === key && D.holdsUnsaved(d));

  /** The restored text has a draft under its own keys before the old one goes. */
  const replaceDraft = (old: string, keys: readonly string[]) => {
    for (const key of keys) dirty.add(key);
    void writeDirty();
    void enqueue(async () => {
      if (enabled && keys.some((key) => isHeld(key) && !written.has(key))) return;
      await services.remove(projectId, old).catch(deleteFailed);
    });
  };

  /** The file cannot take the draft: its text is not lost. */
  const restoreUntitled = (draft: Draft, why: string | null) => {
    const state = docs.getState();
    state.newUntitled();
    const id = docs.getState().activeId;
    const doc = docs.getState().docs.find((d) => d.id === id);
    if (!id || !doc) return;
    const key = draftKey(doc);
    docs.getState().edit(id, draft.text);
    if (key !== draft.key) {
      replaceDraft(draft.key, key === null ? [] : [key]);
      // A draft this session wrote under that key just before went with it: written again.
      if (written.delete(draft.key)) follow();
    }
    notify(
      why === null
        ? `Restored ${draft.title} as ${doc.title}`
        : `${why}; its draft is in ${doc.title}`,
    );
  };

  const store = createStore<DraftsState>()((set, get) => ({
    recovery: [],
    async discard(key) {
      if (!get().recovery.some((d) => d.key === key)) return;
      set({ recovery: get().recovery.filter((d) => d.key !== key) });
      const done = remove(key);
      // This session's draft under the same key went with it: written again.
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
      // Keystrokes in an open tab of the file are handed over first: unsaved work there is never
      // replaced.
      docs.getState().flushEdits();
      const open = docs.getState().docs.find((d) => d.id === id);
      if (open && D.isDirty(open)) {
        set({ recovery: [...get().recovery, draft] });
        notify(`Save or discard the changes in ${draft.title} first, then restore the draft`);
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
        notify(`${draft.title} has unsaved changes now; the draft is kept`);
        return;
      }
      // This session's own from now on: deleted when the document is saved or its changes
      // discarded.
      const own = draftKey(doc);
      if (own === key) written.set(key, draft.text);
      docs.getState().activate(doc.id);
      docs.getState().edit(doc.id, draft.text);
      if (own !== key) replaceDraft(key, own === null ? [] : [own]);
      const held = D.baselineOf(doc);
      const changedOnDisk =
        draft.baseline === null ||
        held === null ||
        held.sha256 !== draft.baseline.sha256 ||
        held.size !== draft.baseline.size;
      const after = docs.getState().docs.find((d) => d.id === doc.id);
      if (after && !D.isDirty(after)) {
        notify(`The draft of ${draft.title} is the same as the file on disk`, "info");
        return;
      }
      if (changedOnDisk) docs.getState().compare(doc.id, true);
      notify(
        changedOnDisk
          ? `Restored the draft of ${draft.title}. The file changed on disk since: compare before you save over it.`
          : `Restored the draft of ${draft.title}`,
      );
    },
  }));
  offered = {
    get: () => store.getState().recovery,
    set: (recovery) => store.setState({ recovery }),
  };

  follow();

  const flush = () => {
    // Every unsaved document now, not only those changed since the last timer.
    if (enabled && !stopped) for (const key of current().keys()) dirty.add(key);
    return writeDirty();
  };

  return {
    store,
    setEnabled(on) {
      if (on === enabled) return;
      enabled = on;
      if (!on) {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        dirty.clear();
        written.clear();
        unanswered.push(...offered.get());
        offered.set([]);
        return;
      }
      // Before the first write, which would replace one of them. Those that Settings deleted are gone.
      void enqueue(async () => {
        const back = unanswered;
        unanswered = [];
        if (back.length === 0) return;
        const there = await services.list(projectId).catch(() => back);
        const keys = new Set(there.map((d) => d.key));
        if (!stopped) offered.set([...offered.get(), ...back.filter((d) => keys.has(d.key))]);
      });
      follow();
    },
    flush,
    async keep() {
      if (!enabled || stopped) return NOTHING_KEPT;
      docs.getState().flushEdits();
      await flush();
      const now = current();
      secured = [...now].filter(([key, d]) => written.get(key) === d.text).map(([key]) => key);
      const documents = docs.getState().docs.filter((d) => secured.includes(draftKey(d) ?? ""));
      return { documents: new Set(documents.map((d) => d.id)), forms: secured.includes(FORMS_KEY) };
    },
    async leaveKept() {
      docs.getState().flushEdits();
      dirty.clear();
      for (const key of secured) dirty.add(key);
      const done = writeDirty();
      stopped = true;
      await done;
    },
    async discardWritten() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      dirty.clear();
      stopped = true;
      const keys = [...written.keys()];
      written.clear();
      const rest = enabled ? (forms?.read(true) ?? null) : null;
      await Promise.all(
        keys.filter((key) => rest === null || key !== FORMS_KEY).map((key) => remove(key)),
      );
      if (rest !== null && rest.length <= DRAFT_MAX_CHARS)
        await enqueue(() => services.write(projectId, formDraft(rest)));
    },
    handOver(docId) {
      const doc = docs.getState().docs.find((d) => d.id === docId);
      const key = doc ? draftKey(doc) : null;
      if (key === null) return () => undefined;
      dirty.add(key);
      void writeDirty();
      if (!written.delete(key)) return () => undefined;
      return () => {
        // Not when the document has come back meanwhile.
        if (enabled && !stopped && !written.has(key)) void remove(key);
      };
    },
    async offer(only) {
      let keys: string[] | null = null;
      const reading: (Promise<void> | void)[] = [];
      // In turn with the writes, so that each of them finds what it would write over.
      await enqueue(async () => {
        const first = firstOffer && !only;
        let found: Draft[];
        try {
          found = await (first ? readEarlier() : services.list(projectId));
        } catch (e) {
          notify(`Could not read the drafts of unsaved documents: ${toIpcError(e).message}`);
          return;
        }
        if (only) found = found.filter((d) => only.includes(d.key));
        keys = found.map((d) => d.key);
        if (stopped) return;
        // All that was there before this session wrote is an earlier one's, whatever is open now.
        const known = new Set(first ? [] : [...written.keys(), ...current().keys()]);
        // What was written meanwhile is joined with the earlier texts.
        known.delete(FORMS_KEY);
        for (const d of offered.get()) known.add(d.key);
        const fresh = found.filter((d) => !known.has(d.key));
        // Another window's texts give way to this window's own, and to an untitled document's name.
        const isTheirs = (d: Draft) => d.kind === "form" && d.key !== FORMS_KEY;
        fresh.sort((a, b) => Number(isTheirs(a)) - Number(isTheirs(b)));
        reading.push(...fresh.map(bringBack));
        if (first) firstOffer = false;
      });
      await Promise.all(reading);
      return keys;
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      unsubscribeDocs();
      unsubscribeForms?.();
    },
  };
}
