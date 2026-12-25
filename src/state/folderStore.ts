// What the tasks and the decisions stores share: summaries pushed over one channel for all
// projects, details loaded while shown.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { Source, SourceState } from "./sources";

/** `error`: the last re-list failed, the summary shown is the last good one. */
export type ProjectState<Sum> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; summary: Sum; receivedAt: number; error: string | null; refreshing: boolean };

export type DetailState<Det> =
  | { kind: "loading" }
  | { kind: "loaded"; detail: Det; refreshing: boolean; error: string | null }
  | { kind: "missing" }
  | { kind: "error"; message: string };

/** Without the channel the views still list, but do not follow changes. */
export type Live = { kind: "idle" } | { kind: "live" } | { kind: "failed"; message: string };

export interface FolderApi<Sum, Det> {
  byProject: Readonly<Record<string, ProjectState<Sum>>>;
  /** Keyed by `detailKeyOf(projectId, id)`. */
  details: Readonly<Record<string, DetailState<Det>>>;
  live: Live;
  start(): Promise<void>;
  track(projectId: string): void;
  refresh(projectId: string): void;
  watchDetail(projectId: string, id: string): () => void;
  reloadDetail(projectId: string, id: string): void;
  /** Late answers and updates for it are ignored. */
  forget(projectId: string): void;
  sourceOf(projectId: string): Source<Sum>;
}

interface FolderServices<Sum, Det> {
  listen(onUpdate: (update: { id: string; summary: Sum }) => void): Promise<void>;
  /** `fresh`: read the folder now instead of the latest derivation. */
  list(projectId: string, fresh?: boolean): Promise<Sum>;
  show(projectId: string, id: string): Promise<Det>;
  now?(): number;
}

interface Track {
  consumers: number;
  running: boolean;
  /** Another version was listed during the fetch: one more after it. */
  pending: boolean;
  /** Increments with every fetch; an answer of an earlier one is ignored. */
  gen: number;
}

const detailKeyOf = (projectId: string, id: string): string => `${projectId}\n${id}`;

function splitKey(key: string): [string, string] {
  const i = key.indexOf("\n");
  return [key.slice(0, i), key.slice(i + 1)];
}

export interface FolderCore<Sum, Det, S extends FolderApi<Sum, Det>> {
  get(): S;
  set(patch: (s: S) => Partial<S>): void;
  forgotten: Set<string>;
  tracks: Map<string, Track>;
  /** As the backend last gave it. */
  base: Map<string, Sum>;
  putDetail(key: string, d: DetailState<Det> | undefined): void;
  show(projectId: string, summary: Sum, receivedAt: number): void;
  accept(projectId: string, summary: Sum): void;
  list(projectId: string): void;
  load(projectId: string, id: string): void;
}

interface FolderConfig<Sum extends { revision: number }, Det, S extends FolderApi<Sum, Det>> {
  services: FolderServices<Sum, Det>;
  follow(core: FolderCore<Sum, Det, S>, projectId: string, id: string, summary: Sum): void;
  /** Before the revision is compared. */
  onSummary?(core: FolderCore<Sum, Det, S>, projectId: string, summary: Sum): void;
  /** Before a detail is read again because the user asked for it. */
  onReload?(core: FolderCore<Sum, Det, S>, projectId: string): void;
  display?(projectId: string, summary: Sum): Sum;
  /** The returned patch goes into the same state change. */
  onForget?(projectId: string, s: S): Partial<S> | void;
}

export function createFolderStore<
  Sum extends { revision: number },
  Det,
  S extends FolderApi<Sum, Det>,
>(
  config: FolderConfig<Sum, Det, S>,
  extend: (core: FolderCore<Sum, Det, S>) => Omit<S, keyof FolderApi<Sum, Det>>,
): StoreApi<S> {
  const { services } = config;
  const now = services.now ?? Date.now;
  /** An older answer is ignored. */
  const lists = new Map<string, number>();
  const tracked = new Set<string>();
  const forgotten = new Set<string>();
  const tracks = new Map<string, Track>();
  const sources = new Map<string, Source<Sum>>();
  const base = new Map<string, Sum>();
  let started: Promise<void> | null = null;

  const store = createStore<S>()((set, get) => {
    const putProject = (projectId: string, p: ProjectState<Sum>) =>
      set((s) => ({ byProject: { ...s.byProject, [projectId]: p } }) as Partial<S>);
    const putDetail = (key: string, d: DetailState<Det> | undefined) =>
      set((s) => {
        const details = { ...s.details };
        if (d) details[key] = d;
        else delete details[key];
        return { details } as Partial<S>;
      });

    const show = (projectId: string, summary: Sum, receivedAt: number) =>
      putProject(projectId, {
        kind: "ready",
        summary: config.display ? config.display(projectId, summary) : summary,
        receivedAt,
        error: null,
        refreshing: false,
      });

    const accept = (projectId: string, summary: Sum) => {
      if (forgotten.has(projectId)) return;
      config.onSummary?.(core, projectId, summary);
      const held = base.get(projectId);
      if (held && held.revision >= summary.revision) {
        const p = get().byProject[projectId];
        if (p?.kind === "ready" && (p.refreshing || p.error))
          putProject(projectId, { ...p, refreshing: false, error: null });
        return;
      }
      base.set(projectId, summary);
      show(projectId, summary, now());
      for (const [key, t] of tracks) {
        const [pid, id] = splitKey(key);
        if (pid !== projectId || t.consumers === 0) continue;
        config.follow(core, projectId, id, summary);
      }
    };

    const load = (projectId: string, id: string) => {
      const key = detailKeyOf(projectId, id);
      const t = tracks.get(key);
      if (!t || t.consumers === 0 || forgotten.has(projectId)) return;
      if (t.running) {
        t.pending = true;
        return;
      }
      t.running = true;
      t.pending = false;
      const gen = ++t.gen;
      const d = get().details[key];
      putDetail(key, d?.kind === "loaded" ? { ...d, refreshing: true } : { kind: "loading" });
      const current = () => tracks.get(key) === t && t.gen === gen;
      services
        .show(projectId, id)
        .then(
          (detail) => {
            if (current())
              putDetail(key, { kind: "loaded", detail, refreshing: false, error: null });
          },
          (e: unknown) => {
            if (!current()) return;
            const err = toIpcError(e);
            const was = get().details[key];
            putDetail(
              key,
              err.kind === "NotFound"
                ? { kind: "missing" }
                : was?.kind === "loaded"
                  ? { ...was, refreshing: false, error: err.message }
                  : { kind: "error", message: err.message },
            );
          },
        )
        .finally(() => {
          if (!current()) return;
          t.running = false;
          if (t.pending && t.consumers > 0) load(projectId, id);
        });
    };

    const list = (projectId: string, fresh = false) => {
      if (forgotten.has(projectId)) return;
      const n = (lists.get(projectId) ?? 0) + 1;
      lists.set(projectId, n);
      const held = get().byProject[projectId];
      if (!held || held.kind === "error") putProject(projectId, { kind: "loading" });
      else if (held.kind === "ready") putProject(projectId, { ...held, refreshing: true });
      // A synchronous failure is an answer too: it never breaks the caller (a project open).
      Promise.resolve()
        .then(() => (fresh ? services.list(projectId, true) : services.list(projectId)))
        .then(
          (summary) => {
            if (lists.get(projectId) === n) accept(projectId, summary);
          },
          (e: unknown) => {
            if (lists.get(projectId) !== n || forgotten.has(projectId)) return;
            const message = toIpcError(e).message;
            const was = get().byProject[projectId];
            putProject(
              projectId,
              was?.kind === "ready"
                ? { ...was, refreshing: false, error: message }
                : { kind: "error", message },
            );
          },
        );
    };

    const core: FolderCore<Sum, Det, S> = {
      get,
      set: (patch) => set(patch),
      forgotten,
      tracks,
      base,
      putDetail,
      show,
      accept,
      list,
      load,
    };

    const shared: FolderApi<Sum, Det> = {
      byProject: {},
      details: {},
      live: { kind: "idle" },
      start() {
        started ??= services
          .listen((u) => accept(u.id, u.summary))
          .then(
            () => {
              set({ live: { kind: "live" } } as Partial<S>);
              // Updates sent before the channel was in place are lost: every tracked project is
              // listed again.
              for (const id of tracked) list(id);
            },
            (e: unknown) =>
              set({ live: { kind: "failed", message: toIpcError(e).message } } as Partial<S>),
          );
        return started;
      },
      track(projectId) {
        forgotten.delete(projectId);
        tracked.add(projectId);
        list(projectId);
      },
      refresh(projectId) {
        if (tracked.has(projectId)) list(projectId, true);
      },
      watchDetail(projectId, id) {
        const key = detailKeyOf(projectId, id);
        let t = tracks.get(key);
        if (!t) {
          t = { consumers: 0, running: false, pending: false, gen: 0 };
          tracks.set(key, t);
        }
        const track = t;
        track.consumers += 1;
        if (track.consumers === 1) {
          const summary = base.get(projectId);
          // Before the summary is known the detail loads anyway (a restored tab); it is checked
          // when that arrives.
          if (summary) config.follow(core, projectId, id, summary);
          else load(projectId, id);
        }
        let shown = true;
        return () => {
          if (!shown) return;
          shown = false;
          track.consumers -= 1;
          if (track.consumers > 0 || tracks.get(key) !== track) return;
          tracks.delete(key);
          track.gen += 1;
          putDetail(key, undefined);
        };
      },
      reloadDetail(projectId, id) {
        config.onReload?.(core, projectId);
        load(projectId, id);
      },
      forget(projectId) {
        forgotten.add(projectId);
        tracked.delete(projectId);
        lists.delete(projectId);
        base.delete(projectId);
        for (const [key, t] of tracks) {
          if (splitKey(key)[0] !== projectId) continue;
          t.gen += 1;
          tracks.delete(key);
        }
        sources.get(projectId)?.dispose();
        sources.delete(projectId);
        set((s) => {
          const byProject = { ...s.byProject };
          delete byProject[projectId];
          const details = Object.fromEntries(
            Object.entries(s.details).filter(([k]) => splitKey(k)[0] !== projectId),
          );
          return { ...config.onForget?.(projectId, s), byProject, details } as Partial<S>;
        });
      },
      sourceOf(projectId) {
        let source = sources.get(projectId);
        if (!source) {
          source = pushedSource(store, projectId);
          if (!forgotten.has(projectId)) sources.set(projectId, source);
        }
        return source;
      },
    };
    return { ...shared, ...extend(core) } as S;
  });
  return store;
}

function sourceState<Sum>(p: ProjectState<Sum> | undefined): SourceState<Sum> {
  if (!p || p.kind === "loading")
    return { data: null, updatedAt: null, error: null, loading: true };
  if (p.kind === "error") return { data: null, updatedAt: null, error: p.message, loading: false };
  return { data: p.summary, updatedAt: p.receivedAt, error: p.error, loading: p.refreshing };
}

/** `show()` starts nothing and there is no interval; `trigger()` lists again. */
function pushedSource<Sum>(
  folder: StoreApi<Pick<FolderApi<Sum, unknown>, "byProject" | "refresh">>,
  projectId: string,
): Source<Sum> {
  let held = folder.getState().byProject[projectId];
  const store = createStore<SourceState<Sum>>(() => sourceState(held));
  const unsubscribe = folder.subscribe((s) => {
    const p = s.byProject[projectId];
    if (p === held) return;
    held = p;
    store.setState(sourceState(p));
  });
  let disposed = false;
  return {
    store,
    show: () => () => undefined,
    trigger: () => {
      if (!disposed) folder.getState().refresh(projectId);
    },
    setFocused: () => undefined,
    setSeen: () => undefined,
    dispose: () => {
      disposed = true;
      unsubscribe();
    },
  };
}
