// A summary replaces the one held only when its `revision` is newer. A detail is loaded only while
// something shows it, and again with each newer summary, also for a change only `decision_show`
// shows. Nothing here depends on the main window: the Decision Inbox window uses the same store.
import type { StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type {
  DecisionDetail,
  DecisionEntry,
  DecisionsSummary,
  DecisionsUnavailable,
  DecisionsUpdate,
} from "../ipc/types";
import {
  createFolderStore,
  type DetailState as FolderDetailState,
  type FolderApi,
  type FolderCore,
  type Live,
  type ProjectState,
} from "./folderStore";

export interface DecisionsServices {
  listen(onUpdate: (update: DecisionsUpdate) => void): Promise<void>;
  /** `fresh`: read the folder now instead of the latest derivation. */
  list(projectId: string, fresh?: boolean): Promise<DecisionsSummary>;
  show(projectId: string, decisionId: string): Promise<DecisionDetail>;
  archived?(projectId: string): Promise<DecisionsSummary>;
  now?(): number;
}

export type ProjectDecisions = ProjectState<DecisionsSummary>;
export type DetailState = FolderDetailState<DecisionDetail>;

export type ArchivedDecisions =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; entries: DecisionEntry[]; refreshing: boolean };

export type { Live };

export interface DecisionsState extends FolderApi<DecisionsSummary, DecisionDetail> {
  archived: Readonly<Record<string, ArchivedDecisions>>;
  loadArchived(projectId: string): void;
  fetchDetail(projectId: string, decisionId: string): Promise<DecisionDetail>;
}

export type DecisionsStore = StoreApi<DecisionsState>;

export const detailKey = (projectId: string, decisionId: string): string =>
  `${projectId}\n${decisionId}`;

/** The backend checks the same. */
export const validDecisionId = (id: string): boolean => /^DEC-(?!000000)[0-9]{6}$/.test(id);

export const summaryOf = (s: DecisionsState, projectId: string): DecisionsSummary | null => {
  const p = s.byProject[projectId];
  return p?.kind === "ready" ? p.summary : null;
};

/** An unreadable folder or a failed list still counts: the tab says what is wrong. */
export const decisionsAvailable = (s: DecisionsState, projectId: string): boolean => {
  const p = s.byProject[projectId];
  if (!p || p.kind === "loading") return false;
  if (p.kind === "error") return true;
  const why = p.summary.unavailable?.reason;
  return why === undefined || why === "unreadable";
};

export const archivedOf = (a: ArchivedDecisions | undefined): DecisionEntry[] =>
  a?.kind === "ready" ? a.entries : [];

export const entryOf = (
  s: DecisionsState,
  projectId: string,
  decisionId: string,
): DecisionEntry | null =>
  summaryOf(s, projectId)?.entries.find((e) => e.id === decisionId) ??
  archivedOf(s.archived[projectId]).find((e) => e.id === decisionId) ??
  null;

export type DecisionView =
  | { kind: "loading" }
  | { kind: "unavailable"; unavailable: DecisionsUnavailable }
  | { kind: "missing" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      entry: DecisionEntry;
      detail: DecisionDetail | null;
      /** The last reload failed; the detail shown, if any, is the last good one. */
      error: string | null;
    };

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
  if (d?.kind === "missing") return { kind: "missing" };
  if (!entry) {
    // Gone only when the archive, once read, lacks it too.
    if (p.summary.counts.archived === 0) return { kind: "missing" };
    if (archived?.kind === "error") return { kind: "error", message: archived.message };
    return archived?.kind === "ready" && !archived.refreshing
      ? { kind: "missing" }
      : { kind: "loading" };
  }
  if (d?.kind === "error") return { kind: "error", message: d.message };
  return d?.kind === "loaded"
    ? { kind: "ready", entry, detail: d.detail, error: d.error }
    : { kind: "ready", entry, detail: null, error: null };
}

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

export const MARKER_TEXT: Record<Exclude<DecisionMarker, null>, string> = {
  pending: "open",
  answered: "answered",
  invalid: "invalid file",
  closed: "closed",
};

export const decisionTitle = (decisionId: string, entry: DecisionEntry | null): string =>
  entry?.title ? `${decisionId} · ${entry.title}` : decisionId;

export function createDecisionsStore(services: DecisionsServices): DecisionsStore {
  const archivedLists = new Map<string, number>();

  return createFolderStore<DecisionsSummary, DecisionDetail, DecisionsState>(
    {
      services,
      onSummary(core, projectId, summary) {
        // The archive changed while its list is held.
        const archived = core.get().archived[projectId];
        const before = core.base.get(projectId)?.counts.archived;
        if (archived && archived.kind !== "loading" && before !== summary.counts.archived)
          listArchived(core, projectId);
      },
      follow(core, projectId, decisionId, summary) {
        const key = detailKey(projectId, decisionId);
        if (summary.unavailable) return;
        // A decision moved to the archive stays shown, read from there.
        const listed = summary.entries.some((e) => e.id === decisionId);
        const archived = summary.counts.archived > 0 && !listed;
        if (archived && !isArchived(core, projectId, decisionId)) listArchived(core, projectId);
        if (!listed && !archived) {
          const t = core.tracks.get(key);
          if (t) {
            t.gen += 1;
            t.running = false;
            t.pending = false;
          }
          core.putDetail(key, { kind: "missing" });
          return;
        }
        const d = core.get().details[key];
        if (d?.kind === "loaded" && d.detail.revision >= summary.revision) return;
        core.load(projectId, decisionId);
      },
      onReload(core, projectId) {
        if (core.get().archived[projectId]?.kind === "error") listArchived(core, projectId);
      },
      onForget(projectId, s) {
        archivedLists.delete(projectId);
        const archived = { ...s.archived };
        delete archived[projectId];
        return { archived };
      },
    },
    (core) => ({
      archived: {},
      loadArchived: (projectId) => listArchived(core, projectId),
      fetchDetail: (projectId, decisionId) => services.show(projectId, decisionId),
    }),
  );

  function listArchived(
    core: FolderCore<DecisionsSummary, DecisionDetail, DecisionsState>,
    projectId: string,
  ) {
    if (core.forgotten.has(projectId) || !services.archived) return;
    const put = (a: ArchivedDecisions) =>
      core.set((s) => ({ archived: { ...s.archived, [projectId]: a } }));
    const n = (archivedLists.get(projectId) ?? 0) + 1;
    archivedLists.set(projectId, n);
    const held = core.get().archived[projectId];
    put(held?.kind === "ready" ? { ...held, refreshing: true } : { kind: "loading" });
    services.archived!(projectId).then(
      (summary) => {
        if (archivedLists.get(projectId) !== n || core.forgotten.has(projectId)) return;
        put({
          kind: "ready",
          entries: summary.entries.filter((e) => e.archived),
          refreshing: false,
        });
      },
      (e: unknown) => {
        if (archivedLists.get(projectId) !== n || core.forgotten.has(projectId)) return;
        put({ kind: "error", message: toIpcError(e).message });
      },
    );
  }

  function isArchived(
    core: FolderCore<DecisionsSummary, DecisionDetail, DecisionsState>,
    projectId: string,
    decisionId: string,
  ) {
    return archivedOf(core.get().archived[projectId]).some((e) => e.id === decisionId);
  }
}

/** For views rendered without a host: every project loads for ever. */
export const NO_DECISIONS: DecisionsStore = createDecisionsStore({
  listen: () => new Promise(() => undefined),
  list: () => new Promise(() => undefined),
  show: () => new Promise(() => undefined),
});
