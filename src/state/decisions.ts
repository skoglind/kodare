// Each open project's decisions as the frontend knows them (T-M7-01, REQ-DEC-10, D-176): the backend derives the
// AI workspace's `decisions/` folder and pushes a project's new summary over one channel for all projects
// (`decisions_listen`, routed here by the project's session id); `decisions_list` gives the first summary (and a
// re-sync), `decision_show` one decision in full.
//
// - A summary replaces the one held only when its `revision` is newer: a list answer that comes after a pushed update
//   is not taken back.
// - A decision's detail is loaded only while something shows it (`watchDetail`: a `decision:` tab, the Inbox window
//   later) and loaded again when a newer summary arrives (any derived change, also one only `decision_show` shows,
//   D-176); one fetch at a time per decision, an update during a fetch runs one more after it.
// - A decision the summary no longer lists is "missing" (its tab says so rather than closing); a NotFound answer too.
// - The summary is also each project's widget source (`sourceOf`, the M9 scheduler's interface, ADR-0011): pushed,
//   so nothing polls; `trigger()` lists again.
// - `start()` subscribes once per page (call it again after a reload: a new page has a new store); it lists every
//   project tracked so far again, as updates may have been missed before the channel was in place.
// - `forget()` with the project session (teardown, F-M3-A-08): late answers and updates for it are ignored.
//
// - Archived decisions (T-INV-50) are not in the summary: `loadArchived()` lists them (`decisions_archived`) for
//   History's "Archived", and a shown decision that left the summary for the archive stays shown (read-only),
//   loaded from the archive. The list is loaded again when the summary's archived count changes while it is held.
//
// Nothing here depends on the main window's layout: the Decision Inbox window (T-M7-06) uses the same store.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type {
  DecisionDetail,
  DecisionEntry,
  DecisionsSummary,
  DecisionsUnavailable,
  DecisionsUpdate,
} from "../ipc/types";
import type { Source, SourceState } from "./sources";

export interface DecisionsServices {
  listen(onUpdate: (update: DecisionsUpdate) => void): Promise<void>;
  /** `fresh`: read the folder now instead of the latest derivation (the user's Refresh, T-INV-07 / WB-18). */
  list(projectId: string, fresh?: boolean): Promise<DecisionsSummary>;
  show(projectId: string, decisionId: string): Promise<DecisionDetail>;
  /** The archived decisions (T-INV-50); without it, none are listed. */
  archived?(projectId: string): Promise<DecisionsSummary>;
  /** The clock (tests). */
  now?(): number;
}

/** A project's summary: loading (first list), failed with no summary yet, or known (`error`: the last re-list
 * failed, the summary shown is the last good one). */
export type ProjectDecisions =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      summary: DecisionsSummary;
      /** When the summary arrived (ms). */
      receivedAt: number;
      error: string | null;
      /** A re-list runs. */
      refreshing: boolean;
    };

/** One decision in full, as loaded for whoever shows it. */
export type DetailState =
  | { kind: "loading" }
  | { kind: "loaded"; detail: DecisionDetail; refreshing: boolean; error: string | null }
  /** The folder has no such decision (any more). */
  | { kind: "missing" }
  | { kind: "error"; message: string };

/** A project's archived decisions (T-INV-50), once asked for. */
export type ArchivedDecisions =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; entries: DecisionEntry[]; refreshing: boolean };

/** Whether the channel is in place: before `start()`, live, or it could not be set up (the summaries still load,
 * but do not follow changes). */
export type Live = { kind: "idle" } | { kind: "live" } | { kind: "failed"; message: string };

export interface DecisionsState {
  byProject: Readonly<Record<string, ProjectDecisions>>;
  /** Keyed by `detailKey(projectId, decisionId)`; only decisions something shows. */
  details: Readonly<Record<string, DetailState>>;
  /** Each project's archived decisions, once `loadArchived` asked for them (T-INV-50). */
  archived: Readonly<Record<string, ArchivedDecisions>>;
  live: Live;
  /** Subscribes to the backend's channel (once per page) and lists every tracked project again. */
  start(): Promise<void>;
  /** A project opened: its summary is listed (again). */
  track(projectId: string): void;
  /** Lists the project's summary again (a manual refresh, the widget source's trigger). */
  refresh(projectId: string): void;
  /** Decision `decisionId` is shown: loaded now and whenever the summary changes; the returned function ends it. */
  watchDetail(projectId: string, decisionId: string): () => void;
  /** Loads a shown decision again now (a "Retry"). */
  reloadDetail(projectId: string, decisionId: string): void;
  /** Lists the project's archived decisions (again): History's "Archived" (T-INV-50). */
  loadArchived(projectId: string): void;
  /** One decision in full, once, without following it (History's full-text search, T-M7-03). */
  fetchDetail(projectId: string, decisionId: string): Promise<DecisionDetail>;
  /** The project closed: its summary, details and source go; late answers for it are ignored. */
  forget(projectId: string): void;
  /** The project's summary as a widget source (one per project, kept until `forget`). */
  sourceOf(projectId: string): Source<DecisionsSummary>;
}

export type DecisionsStore = StoreApi<DecisionsState>;

/** The key of a decision's detail. */
export const detailKey = (projectId: string, decisionId: string): string =>
  `${projectId}\n${decisionId}`;

/** A decision id the protocol allows (`DEC-` and six digits, not all zero), as the backend checks it. */
export const validDecisionId = (id: string): boolean => /^DEC-(?!000000)[0-9]{6}$/.test(id);

/** The project's summary, when one is known. */
export const summaryOf = (s: DecisionsState, projectId: string): DecisionsSummary | null => {
  const p = s.byProject[projectId];
  return p?.kind === "ready" ? p.summary : null;
};

/** Whether the project's AI workspace has a `decisions/` folder Kodare knows of: the Decisions tab shows only then
 * (TASK-000052, as `tasksAvailable` for the Tasks tab). An unreadable folder or a failed list still counts: the tab
 * says what is wrong. */
export const decisionsAvailable = (s: DecisionsState, projectId: string): boolean => {
  const p = s.byProject[projectId];
  if (!p || p.kind === "loading") return false;
  if (p.kind === "error") return true;
  const why = p.summary.unavailable?.reason;
  return why === undefined || why === "unreadable";
};

/** The archived entries of a project, when they are loaded (T-INV-50). */
export const archivedOf = (a: ArchivedDecisions | undefined): DecisionEntry[] =>
  a?.kind === "ready" ? a.entries : [];

/** The summary's entry for a decision, when the summary (or the loaded archive) lists it. */
export const entryOf = (
  s: DecisionsState,
  projectId: string,
  decisionId: string,
): DecisionEntry | null =>
  summaryOf(s, projectId)?.entries.find((e) => e.id === decisionId) ??
  archivedOf(s.archived[projectId]).find((e) => e.id === decisionId) ??
  null;

/** What a decision's tab or view shows (T-M7-01 placeholder, T-M7-03's view). */
export type DecisionView =
  | { kind: "loading" }
  /** No decisions state: why (the AI workspace, no `decisions/` — "Initialize structure" —, unreadable). */
  | { kind: "unavailable"; unavailable: DecisionsUnavailable }
  | { kind: "missing" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      entry: DecisionEntry;
      detail: DecisionDetail | null;
      refreshing: boolean;
      /** The last reload failed (the detail shown, if any, is the last good one). */
      error: string | null;
    };

export const decisionView = (
  s: DecisionsState,
  projectId: string,
  decisionId: string,
): DecisionView =>
  viewFrom(
    s.byProject[projectId],
    s.details[detailKey(projectId, decisionId)],
    decisionId,
    s.archived[projectId],
  );

/** `decisionView` from the project's summary and the decision's detail (for selectors that keep references); an
 * archived decision's entry comes from the loaded archive (T-INV-50). */
export function viewFrom(
  p: ProjectDecisions | undefined,
  d: DetailState | undefined,
  decisionId: string,
  archived?: ArchivedDecisions,
): DecisionView {
  if (!p || p.kind === "loading") return { kind: "loading" };
  if (p.kind === "error") return { kind: "error", message: p.message };
  if (p.summary.unavailable) return { kind: "unavailable", unavailable: p.summary.unavailable };
  const entry =
    p.summary.entries.find((e) => e.id === decisionId) ??
    archivedOf(archived).find((e) => e.id === decisionId);
  if (!entry || d?.kind === "missing") return { kind: "missing" };
  if (d?.kind === "error") return { kind: "error", message: d.message };
  return d?.kind === "loaded"
    ? { kind: "ready", entry, detail: d.detail, refreshing: d.refreshing, error: d.error }
    : { kind: "ready", entry, detail: null, refreshing: true, error: null };
}

/** The status marker of a decision's tab: waiting for an answer, answered, invalid, closed, or nothing known. */
export type DecisionMarker = "pending" | "answered" | "invalid" | "closed" | null;

export const markerOf = (entry: DecisionEntry | null): DecisionMarker => {
  switch (entry?.status) {
    case "pending":
      return "pending";
    case "answered":
      return "answered";
    case "invalid":
      return "invalid";
    case "superseded":
    case "withdrawn":
      return "closed";
    default:
      return null;
  }
};

/** The marker in words (the tab's accessible name and tooltip). */
export const MARKER_TEXT: Record<Exclude<DecisionMarker, null>, string> = {
  pending: "waiting for you",
  answered: "answered",
  invalid: "invalid file",
  closed: "closed",
};

/** The tab title of a decision: "DEC-000012 · Title" once the summary lists it with a title. */
export const decisionTitle = (decisionId: string, entry: DecisionEntry | null): string =>
  entry?.title ? `${decisionId} · ${entry.title}` : decisionId;

interface DetailTrack {
  consumers: number;
  running: boolean;
  /** A newer summary came during the fetch: one more after it. */
  pending: boolean;
  /** Increments with every fetch; an answer of an earlier one (or after the last consumer left) is ignored. */
  gen: number;
}

export function createDecisionsStore(services: DecisionsServices): DecisionsStore {
  const now = services.now ?? Date.now;
  /** The latest list request per project: an older answer is ignored. */
  const lists = new Map<string, number>();
  const tracked = new Set<string>();
  /** Closed projects: their late answers and updates are ignored. */
  const forgotten = new Set<string>();
  const tracks = new Map<string, DetailTrack>();
  const sources = new Map<string, Source<DecisionsSummary>>();
  let started: Promise<void> | null = null;

  const store = createStore<DecisionsState>()((set, get) => {
    const putProject = (projectId: string, p: ProjectDecisions) =>
      set((s) => ({ byProject: { ...s.byProject, [projectId]: p } }));
    const putDetail = (key: string, d: DetailState | undefined) =>
      set((s) => {
        const details = { ...s.details };
        if (d) details[key] = d;
        else delete details[key];
        return { details };
      });

    const putArchived = (projectId: string, a: ArchivedDecisions) =>
      set((s) => ({ archived: { ...s.archived, [projectId]: a } }));
    const archivedLists = new Map<string, number>();
    const listArchived = (projectId: string) => {
      if (forgotten.has(projectId) || !services.archived) return;
      const n = (archivedLists.get(projectId) ?? 0) + 1;
      archivedLists.set(projectId, n);
      const held = get().archived[projectId];
      putArchived(
        projectId,
        held?.kind === "ready" ? { ...held, refreshing: true } : { kind: "loading" },
      );
      Promise.resolve()
        .then(() => services.archived!(projectId))
        .then(
          (summary) => {
            if (archivedLists.get(projectId) !== n || forgotten.has(projectId)) return;
            putArchived(projectId, {
              kind: "ready",
              entries: summary.entries.filter((e) => e.archived),
              refreshing: false,
            });
          },
          (e: unknown) => {
            if (archivedLists.get(projectId) !== n || forgotten.has(projectId)) return;
            putArchived(projectId, { kind: "error", message: toIpcError(e).message });
          },
        );
    };
    /** Whether `decisionId` is among the project's loaded archived decisions. */
    const isArchived = (projectId: string, decisionId: string) =>
      archivedOf(get().archived[projectId]).some((e) => e.id === decisionId);

    /** Takes `summary` for the project when it is newer than the one held; then shown decisions follow it. */
    const accept = (projectId: string, summary: DecisionsSummary) => {
      if (forgotten.has(projectId)) return;
      const held = get().byProject[projectId];
      // The archive grew (or shrank) while its list is held: list it again (T-INV-50).
      const archived = get().archived[projectId];
      const before = held?.kind === "ready" ? held.summary.counts.archived : undefined;
      if (archived && archived.kind !== "loading" && before !== summary.counts.archived)
        listArchived(projectId);
      if (held?.kind === "ready" && held.summary.revision >= summary.revision) {
        if (held.refreshing || held.error) putProject(projectId, { ...held, refreshing: false });
        return;
      }
      putProject(projectId, {
        kind: "ready",
        summary,
        receivedAt: now(),
        error: null,
        refreshing: false,
      });
      for (const [key, t] of tracks) {
        const [pid, decisionId] = splitKey(key);
        if (pid !== projectId || t.consumers === 0) continue;
        follow(projectId, decisionId!, summary);
      }
    };

    /** A shown decision after a new summary: missing when not listed, else loaded again (unless unavailable). */
    const follow = (projectId: string, decisionId: string, summary: DecisionsSummary) => {
      const key = detailKey(projectId, decisionId);
      if (summary.unavailable) return;
      // A decision moved to the archive (T-INV-50) stays shown, read from there.
      const archived =
        summary.counts.archived > 0 && !summary.entries.some((e) => e.id === decisionId);
      if (archived && !isArchived(projectId, decisionId)) listArchived(projectId);
      if (!summary.entries.some((e) => e.id === decisionId) && !archived) {
        const t = tracks.get(key);
        if (t) {
          t.gen += 1;
          t.running = false;
          t.pending = false;
        }
        putDetail(key, { kind: "missing" });
        return;
      }
      const d = get().details[key];
      if (d?.kind === "loaded" && d.detail.revision >= summary.revision) return;
      load(projectId, decisionId);
    };

    const load = (projectId: string, decisionId: string) => {
      const key = detailKey(projectId, decisionId);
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
      Promise.resolve()
        .then(() => services.show(projectId, decisionId))
        .then(
          (detail) => {
            if (!current()) return;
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
          if (t.pending && t.consumers > 0) load(projectId, decisionId);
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

    return {
      byProject: {},
      details: {},
      archived: {},
      live: { kind: "idle" },
      start() {
        started ??= Promise.resolve()
          .then(() => services.listen((u) => accept(u.id, u.summary)))
          .then(
            () => {
              set({ live: { kind: "live" } });
              // Updates sent before the channel was in place are lost: every tracked project is listed again.
              for (const id of tracked) list(id);
            },
            (e: unknown) => set({ live: { kind: "failed", message: toIpcError(e).message } }),
          );
        return started;
      },
      track(projectId) {
        forgotten.delete(projectId);
        tracked.add(projectId);
        list(projectId);
      },
      refresh(projectId) {
        // The user asked: read the folder again, not the latest derivation (WB-18).
        if (tracked.has(projectId)) list(projectId, true);
      },
      watchDetail(projectId, decisionId) {
        const key = detailKey(projectId, decisionId);
        let t = tracks.get(key);
        if (!t) {
          t = { consumers: 0, running: false, pending: false, gen: 0 };
          tracks.set(key, t);
        }
        const track = t;
        track.consumers += 1;
        if (track.consumers === 1) {
          const summary = summaryOf(get(), projectId);
          // Before the summary is known the detail loads anyway (a restored tab); it is checked against the
          // summary when that arrives.
          if (summary) follow(projectId, decisionId, summary);
          else load(projectId, decisionId);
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
      reloadDetail(projectId, decisionId) {
        load(projectId, decisionId);
      },
      loadArchived(projectId) {
        listArchived(projectId);
      },
      fetchDetail(projectId, decisionId) {
        return Promise.resolve().then(() => services.show(projectId, decisionId));
      },
      forget(projectId) {
        forgotten.add(projectId);
        tracked.delete(projectId);
        lists.delete(projectId);
        archivedLists.delete(projectId);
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
          const archived = { ...s.archived };
          delete archived[projectId];
          return { byProject, details, archived };
        });
      },
      sourceOf(projectId) {
        let source = sources.get(projectId);
        if (!source) {
          source = summarySource(store, projectId);
          if (!forgotten.has(projectId)) sources.set(projectId, source);
        }
        return source;
      },
    };
  });
  return store;
}

function splitKey(key: string): [string, string] {
  const i = key.indexOf("\n");
  return [key.slice(0, i), key.slice(i + 1)];
}

/** The source state a project's summary stands for. */
function sourceState(p: ProjectDecisions | undefined): SourceState<DecisionsSummary> {
  if (!p || p.kind === "loading")
    return { data: null, updatedAt: null, error: null, loading: true };
  if (p.kind === "error") return { data: null, updatedAt: null, error: p.message, loading: false };
  return { data: p.summary, updatedAt: p.receivedAt, error: p.error, loading: p.refreshing };
}

/**
 * The project's summary as a widget source (the M9 scheduler's interface): the data is pushed, so `show()` starts
 * nothing and there is no interval; `trigger()` lists again; `dispose()` stops following the store.
 */
function summarySource(decisions: DecisionsStore, projectId: string): Source<DecisionsSummary> {
  let held = decisions.getState().byProject[projectId];
  const store = createStore<SourceState<DecisionsSummary>>(() => sourceState(held));
  const unsubscribe = decisions.subscribe((s) => {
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
      if (!disposed) decisions.getState().refresh(projectId);
    },
    // Pushed by the backend: no fetch of its own to abandon.
    restart: () => {
      if (!disposed) decisions.getState().refresh(projectId);
    },
    setFocused: () => undefined,
    dispose: () => {
      disposed = true;
      unsubscribe();
    },
  };
}

/** A store without a backend: every project loading for ever (views rendered without a host). */
export const NO_DECISIONS: DecisionsStore = createDecisionsStore({
  listen: () => new Promise(() => undefined),
  list: () => new Promise(() => undefined),
  show: () => new Promise(() => undefined),
});
