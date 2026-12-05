// Auto mode's countdown in the frontend (T-M7-04; decision protocol §7.3, D-165, D-166; F-M6-01, -02, -05): for each
// open project, every open proposal Claude Code wrote for a pending decision the project's auto level allows gets a
// countdown; when it runs out without the user stepping in, Kodare asks the backend to commit the proposal as the
// answer (`decision_commit_proposal`, which checks everything again and refuses a paused proposal itself).
//
// - The countdown starts on the summary update that first shows the proposal (never earlier, F-M6-01), with the
//   project's stored countdown (Settings › Project). The proposal's file hash comes from `decision_show`.
// - Any interaction with that decision (a click, a key, focus on it — the decision view and the widget report it) or
//   Pause stops it for good: `pause` records it in the backend (Kodare's own config, F-M6-02) and the proposal stays a
//   suggestion, pre-selected in the answer form. A paused proposal is never sent. Pauses are read back on start, so
//   they survive a restart.
// - A decision edited after Kodare first showed it (F-M6-05), a locked one (`requires_human`), one the level does not
//   cover, or a level of Off: no countdown; the proposal is a suggestion.
// - The backend's refusal `notYet` (not shown for the whole countdown) means not yet: one retry shortly after;
//   `paused` (paused in another window) is a pause; any other refusal ends the countdown and says why (`stopped`).
//   The refusal's `reason` code decides, never its text (T-INV-49, WB-22).
//
// One store per page; it only reads the decisions store. The widget reads it through `countdownOf` (widgets/decisions).
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type {
  DecisionAnswerOutcome,
  DecisionAutoLevel,
  DecisionAutoSettings,
  DecisionEntry,
  DecisionPausedProposal,
} from "../ipc/types";
import { detailKey, type DecisionsStore } from "./decisions";

export interface DecisionAutoServices {
  status(projectId: string): Promise<DecisionAutoSettings>;
  set(projectId: string, level: DecisionAutoLevel, seconds: number): Promise<DecisionAutoSettings>;
  commit(projectId: string, decisionId: string, sha256: string): Promise<DecisionAnswerOutcome>;
  pause(projectId: string, decisionId: string, sha256: string): Promise<void>;
  paused(projectId: string): Promise<DecisionPausedProposal[]>;
  /** The clock (tests use fake timers, which move Date.now too). */
  now?(): number;
}

/** What auto mode does with a decision's open proposal. */
export type AutoState =
  /** Counting down: Kodare commits the proposal at `endsAt` (ms) unless the user steps in. */
  | { kind: "running"; endsAt: number; seconds: number }
  /** The user stepped in: the proposal is a suggestion for good. */
  | { kind: "paused" }
  /** Asking the backend to commit it. */
  | { kind: "committing" }
  /** The backend did not commit it (`message` says why): a suggestion. */
  | { kind: "stopped"; message: string };

/** A project's auto mode as known: loading, or the stored setting (or why it could not be read). */
export type ProjectAuto =
  | { kind: "loading" }
  | { kind: "ready"; settings: DecisionAutoSettings }
  | { kind: "error"; message: string };

export interface DecisionAutoState {
  byProject: Readonly<Record<string, ProjectAuto>>;
  /** Keyed by `detailKey(projectId, decisionId)`; only decisions with an open proposal auto mode acts on. */
  states: Readonly<Record<string, AutoState>>;
  /** The clock as of the last tick (ms): moves twice a second while a countdown runs, so readers of the seconds left
   * render again (and read the same value until the next tick). */
  at: number;
  /** The user stepped in on decision `decisionId` (any interaction, or Pause): a running countdown stops for good. */
  pause(projectId: string, decisionId: string): void;
  /** The project's level and countdown (Settings › Project): stored by the backend, then applied here. Without
   * `seconds` the countdown is the one in Kodare's config now (set there by hand, DEC-000051), read first. */
  set(projectId: string, level: DecisionAutoLevel, seconds?: number): Promise<DecisionAutoSettings>;
  /** Reads the project's setting again. */
  reload(projectId: string): void;
  /** Stops every timer (page teardown, tests). */
  dispose(): void;
}

export type DecisionAutoStore = StoreApi<DecisionAutoState>;

/** How long after a "not yet" the one retry comes. */
export const RETRY_MS = 1500;
const TICK_MS = 500;

/** Whether the level lets Kodare commit a proposal for this decision (§7.1). */
export function levelAllows(level: DecisionAutoLevel, e: DecisionEntry): boolean {
  if (level === "off" || e.requiresHuman) return false;
  return level === "all_except_locked" || e.priority === "normal";
}

interface Track {
  /** The decision file's hash when the proposal was first shown: an edit starts over (and is never committed). */
  decisionSha: string | null;
  /** When the summary first showed the proposal (ms). */
  shownAt: number;
  /** The proposal file's hash (from `decision_show`); null until known. */
  sha: string | null;
  fetching: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  retried: boolean;
  /** Paused before the hash was known: recorded once it is. */
  pauseWanted: boolean;
}

export function createDecisionAuto(
  decisions: DecisionsStore,
  services: DecisionAutoServices,
): DecisionAutoStore {
  const now = services.now ?? Date.now;
  const tracks = new Map<string, Track>();
  /** `projectId\ndecisionId\nsha` of every paused proposal known. */
  const paused = new Set<string>();
  const loaded = new Set<string>();
  let ticker: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  let unsubscribe = () => undefined as void;
  const pkey = (projectId: string, decisionId: string, sha: string) =>
    `${projectId}\n${decisionId}\n${sha}`;

  const store = createStore<DecisionAutoState>()((set, get) => {
    const putState = (key: string, s: AutoState | undefined) => {
      const was = get().states[key];
      if (was === s || (was && s && JSON.stringify(was) === JSON.stringify(s))) return;
      set((st) => {
        const states = { ...st.states };
        if (s) states[key] = s;
        else delete states[key];
        return { states, at: now() };
      });
    };
    const putProject = (projectId: string, p: ProjectAuto | undefined) =>
      set((st) => {
        const byProject = { ...st.byProject };
        if (p) byProject[projectId] = p;
        else delete byProject[projectId];
        return { byProject };
      });

    const load = (projectId: string) => {
      loaded.add(projectId);
      if (!get().byProject[projectId]) putProject(projectId, { kind: "loading" });
      Promise.all([services.status(projectId), services.paused(projectId).catch(() => [])]).then(
        ([settings, list]) => {
          if (disposed || !loaded.has(projectId)) return;
          for (const p of list) paused.add(pkey(projectId, p.decisionId, p.proposalSha256));
          putProject(projectId, { kind: "ready", settings });
          evaluate();
        },
        (e: unknown) => {
          if (disposed || !loaded.has(projectId)) return;
          putProject(projectId, { kind: "error", message: toIpcError(e).message });
          evaluate();
        },
      );
    };

    const stopTimer = (t: Track) => {
      if (t.timer !== null) clearTimeout(t.timer);
      t.timer = null;
    };

    const isPaused = (projectId: string, decisionId: string, t: Track) =>
      t.pauseWanted || (t.sha !== null && paused.has(pkey(projectId, decisionId, t.sha)));

    const fetchSha = (projectId: string, decisionId: string, key: string, t: Track) => {
      if (t.fetching || t.sha !== null) return;
      t.fetching = true;
      decisions
        .getState()
        .fetchDetail(projectId, decisionId)
        .then(
          (d) => {
            if (tracks.get(key) !== t) return;
            t.fetching = false;
            const p = d.proposal;
            if (p?.state !== "open" || !p.sha256 || d.editedAfterSeen) {
              // Not committable as shown: a suggestion (the summary will move on).
              putState(key, undefined);
              return;
            }
            t.sha = p.sha256;
            if (t.pauseWanted) persistPause(projectId, decisionId, t.sha);
            evaluate();
          },
          () => {
            if (tracks.get(key) !== t) return;
            t.fetching = false;
            putState(key, { kind: "stopped", message: "Kodare could not read the proposal." });
          },
        );
    };

    const persistPause = (projectId: string, decisionId: string, sha: string) => {
      const k = pkey(projectId, decisionId, sha);
      if (paused.has(k)) return;
      paused.add(k);
      // Kept here either way; the backend's record is what survives a restart and what its commit checks.
      services.pause(projectId, decisionId, sha).catch(() => undefined);
    };

    const commit = (projectId: string, decisionId: string, key: string, t: Track) => {
      t.timer = null;
      if (tracks.get(key) !== t || t.sha === null || isPaused(projectId, decisionId, t)) return;
      putState(key, { kind: "committing" });
      services.commit(projectId, decisionId, t.sha).then(
        (o) => {
          if (tracks.get(key) !== t) return;
          if (o.kind === "answered") {
            // The summary's update takes it out of the list.
            putState(key, undefined);
            return;
          }
          // Paused in the other window (the Inbox window, T-M7-06; both keep their own countdown): a pause, not a
          // failure.
          if (o.kind === "notEligible" && o.reason === "paused") {
            paused.add(pkey(projectId, decisionId, t.sha!));
            putState(key, { kind: "paused" });
            runTicker();
            return;
          }
          // "Not yet" (F-M6-01): the proposal has not been shown for the whole countdown.
          if (o.kind === "notEligible" && o.reason === "notYet" && !t.retried) {
            t.retried = true;
            putState(key, {
              kind: "running",
              endsAt: now() + RETRY_MS,
              seconds: Math.ceil(RETRY_MS / 1000),
            });
            t.timer = setTimeout(() => commit(projectId, decisionId, key, t), RETRY_MS);
            return;
          }
          putState(key, { kind: "stopped", message: outcomeText(o) });
        },
        (e: unknown) => {
          if (tracks.get(key) !== t) return;
          putState(key, { kind: "stopped", message: toIpcError(e).message });
        },
      );
    };

    /** Brings every countdown in line with the summaries, the settings and the pauses. */
    const evaluate = () => {
      if (disposed) return;
      const projects = decisions.getState().byProject;
      const seen = new Set<string>();
      for (const [projectId, p] of Object.entries(projects)) {
        if (p.kind !== "ready" || p.summary.unavailable) continue;
        if (!loaded.has(projectId)) load(projectId);
        const auto = get().byProject[projectId];
        for (const e of p.summary.entries) {
          if (e.status !== "pending" || e.proposal !== "open") continue;
          const key = detailKey(projectId, e.id);
          seen.add(key);
          let t = tracks.get(key);
          if (t && t.decisionSha !== e.sha256) {
            stopTimer(t);
            tracks.delete(key);
            t = undefined;
          }
          if (!t) {
            t = {
              decisionSha: e.sha256,
              shownAt: now(),
              sha: null,
              fetching: false,
              timer: null,
              retried: false,
              pauseWanted: false,
            };
            tracks.set(key, t);
          }
          const was = get().states[key];
          if (was?.kind === "committing" || was?.kind === "stopped") continue;
          if (isPaused(projectId, e.id, t)) {
            stopTimer(t);
            putState(key, { kind: "paused" });
            continue;
          }
          const settings = auto?.kind === "ready" ? auto.settings : null;
          if (!settings || e.editedAfterSeen || !levelAllows(settings.level, e)) {
            stopTimer(t);
            putState(key, undefined);
            continue;
          }
          if (t.sha === null) {
            fetchSha(projectId, e.id, key, t);
            continue;
          }
          if (t.retried) continue;
          const endsAt = t.shownAt + settings.countdownSeconds * 1000;
          const running: AutoState = {
            kind: "running",
            endsAt,
            seconds: settings.countdownSeconds,
          };
          if (was?.kind !== "running" || was.endsAt !== endsAt || t.timer === null) {
            stopTimer(t);
            putState(key, running);
            const k = key;
            const track = t;
            const id = e.id;
            t.timer = setTimeout(
              () => commit(projectId, id, k, track),
              Math.max(0, endsAt - now()),
            );
          }
        }
      }
      for (const [key, t] of tracks) {
        if (seen.has(key)) continue;
        stopTimer(t);
        tracks.delete(key);
        putState(key, undefined);
      }
      for (const projectId of [...loaded]) {
        if (projects[projectId]) continue;
        // The project closed: its setting is read again when it opens.
        loaded.delete(projectId);
        putProject(projectId, undefined);
      }
      runTicker();
    };

    const runTicker = () => {
      const any = Object.values(get().states).some((s) => s.kind === "running");
      if (any && ticker === null && !disposed)
        ticker = setInterval(() => set({ at: now() }), TICK_MS);
      else if (!any && ticker !== null) {
        clearInterval(ticker);
        ticker = null;
      }
    };

    queueMicrotask(() => {
      if (disposed) return;
      unsubscribe = decisions.subscribe((s, prev) => {
        if (s.byProject !== prev.byProject) evaluate();
      });
      evaluate();
    });

    return {
      byProject: {},
      states: {},
      at: now(),
      pause(projectId, decisionId) {
        const key = detailKey(projectId, decisionId);
        const t = tracks.get(key);
        if (!t) return;
        const s = get().states[key];
        // Only a countdown that runs (or is about to: its proposal's hash is being read) is paused; a suggestion stays
        // what it is.
        const counting = s?.kind === "running" || s?.kind === "committing";
        if (!counting && !(s === undefined && t.fetching)) return;
        stopTimer(t);
        if (t.sha !== null) persistPause(projectId, decisionId, t.sha);
        else t.pauseWanted = true;
        putState(key, { kind: "paused" });
        runTicker();
      },
      async set(projectId, level, seconds) {
        // Without `seconds`: the countdown in the file now, which may have been changed by hand (DEC-000051).
        const countdown = seconds ?? (await services.status(projectId)).countdownSeconds;
        const settings = await services.set(projectId, level, countdown);
        if (!disposed) {
          putProject(projectId, { kind: "ready", settings });
          evaluate();
        }
        return settings;
      },
      reload(projectId) {
        load(projectId);
      },
      dispose() {
        disposed = true;
        unsubscribe();
        for (const t of tracks.values()) stopTimer(t);
        tracks.clear();
        if (ticker !== null) clearInterval(ticker);
        ticker = null;
      },
    };
  });
  return store;
}

/** Seconds left of a running countdown (whole seconds, rounded up), else null. */
export function secondsLeft(s: AutoState | undefined, at: number): number | null {
  if (s?.kind !== "running") return null;
  return Math.max(0, Math.ceil((s.endsAt - at) / 1000));
}

/** A refused commit in words (the proposal stays a suggestion). */
function outcomeText(o: DecisionAnswerOutcome): string {
  switch (o.kind) {
    case "answered":
      return "";
    case "invalid":
      return "the proposal does not make a valid answer";
    default:
      return o.message;
  }
}
