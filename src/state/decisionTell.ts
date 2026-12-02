// Telling Claude Code that a decision was answered (T-DEC-07; DEC-000014 `tell_claude` = auto; D-293, D-294; it
// supersedes D-162 (a)): when an answer is saved in Kodare, one short line is typed into the project's Claude Code
// once it is idle with an empty prompt, through the safe-send path (`ClaudeWorklog.tell`, src/terminal/claudeWorklog.ts).
//
// - What counts: a decision of an open project whose active answer version grows after the project's baseline and
//   that Kodare on this machine wrote (`provenance: "kodare"`): the user's answer, a correction (version 2, 3, …) and
//   a proposal accepted after the countdown (`claude_auto`). An external answer (pulled with Git, written by hand or
//   by an agent) is not told: Claude reads the files and asks the user about it as the README says.
// - The baseline is a project's first summary that lists its decisions (as the notices', D-187): what is answered
//   then is not news, so opening Kodare or a project types nothing.
// - The line waits while Claude Code is busy, asking, has unsent text in its prompt or is not running; it is tried
//   again on every status report of the project's Claude terminal (`poke`) and every RETRY_MS. Several decisions
//   share one line. One the line would name is dropped first when it is no longer answered, was marked used (Claude
//   acted on it — for example after `kodare-decision wait`), left the summary (archived) or its project closed.
// - Once the text reached the prompt it is not typed again, also when its Enter was not sent (the text is then in
//   the prompt for the user to send).
// - `decisions.tellClaude` (global, default on) off: nothing is queued and what waits is dropped.
import type { DecisionEntry } from "../ipc/types";
import type { TellResult } from "../terminal/claudeWorklog";
import type { DecisionsStore } from "./decisions";

/** How often a waiting line is tried again besides the status reports (ms). */
export const RETRY_MS = 5000;
/** The most decisions one line names; the rest are counted. */
export const TELL_MAX = 8;

/** One answer to tell: the decision, its active version, and whether it was Claude's proposal, accepted. */
export interface Answered {
  id: string;
  version: number;
  auto: boolean;
}

/**
 * The line for `items` (D-294): "Kodare: DEC-000012 answered — read it with `kodare-decision show DEC-000012`."; a
 * correction "DEC-000012 answer corrected (version 2)"; an accepted proposal "DEC-000012 answered (your proposal,
 * accepted)"; several in ID order, "read them with `kodare-decision show <id>`", at most TELL_MAX named.
 */
export const tellLine = (items: readonly Answered[]): string => {
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const what = (a: Answered) =>
    a.version > 1
      ? `${a.id} answer corrected (version ${a.version})`
      : a.auto
        ? `${a.id} answered (your proposal, accepted)`
        : `${a.id} answered`;
  const named = sorted.slice(0, TELL_MAX).map(what);
  const more = sorted.length - named.length;
  if (more > 0) named.push(`${more} more (kodare-decision list)`);
  const how =
    sorted.length === 1
      ? `read it with \`kodare-decision show ${sorted[0]!.id}\``
      : "read them with `kodare-decision show <id>`";
  return `Kodare: ${named.join(", ")} — ${how}.`;
};

export interface DecisionTellServices {
  /** `decisions.tellClaude` now (false while the settings are not loaded). */
  enabled(): boolean;
  /** Types the line into the project's Claude Code, if it is idle now (`ClaudeWorklog.tell`). */
  tell(projectId: string, line: string): Promise<TellResult>;
  setTimeout?(f: () => void, ms: number): unknown;
  clearTimeout?(t: unknown): void;
}

export interface DecisionTell {
  /** The project's Claude terminal reported its status: a waiting line is tried now. */
  poke(projectId: string): void;
  /** The answers waiting to be told in the project, in ID order. */
  waiting(projectId: string): Answered[];
  /** Stops following the store and drops what waits. */
  dispose(): void;
}

/** Whether `e` is an answer Kodare wrote that is still worth telling about. */
const tellable = (e: DecisionEntry): boolean =>
  e.status === "answered" && e.activeVersion !== null && e.provenance === "kodare" && !e.used;

export function createDecisionTell(
  decisions: DecisionsStore,
  services: DecisionTellServices,
): DecisionTell {
  const setTimer = services.setTimeout ?? ((f, ms) => setTimeout(f, ms));
  const clearTimer =
    services.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  /** Per project with a baseline: the active version last seen (or told) per decision. */
  const known = new Map<string, Map<string, number>>();
  /** Per project: what waits to be told, by decision. */
  const queue = new Map<string, Map<string, Answered>>();
  /** Projects with a `tell` running, and whether another try is wanted after it. */
  const running = new Map<string, boolean>();
  const timers = new Map<string, unknown>();
  let disposed = false;

  const drop = (projectId: string) => {
    queue.delete(projectId);
    const t = timers.get(projectId);
    if (t !== undefined) clearTimer(t);
    timers.delete(projectId);
  };

  /** Keeps only what is still worth telling, by the project's current summary. */
  const prune = (projectId: string): Map<string, Answered> | null => {
    const q = queue.get(projectId);
    if (!q) return null;
    const p = decisions.getState().byProject[projectId];
    if (!p || p.kind !== "ready" || !services.enabled()) {
      drop(projectId);
      return null;
    }
    for (const [id, a] of q) {
      const e = p.summary.entries.find((x) => x.id === id);
      if (!e || !tellable(e) || e.activeVersion !== a.version) q.delete(id);
    }
    if (q.size === 0) {
      drop(projectId);
      return null;
    }
    return q;
  };

  const schedule = (projectId: string) => {
    if (disposed || timers.has(projectId)) return;
    timers.set(
      projectId,
      setTimer(() => {
        timers.delete(projectId);
        attempt(projectId);
      }, RETRY_MS),
    );
  };

  const attempt = (projectId: string) => {
    if (disposed) return;
    if (running.has(projectId)) {
      running.set(projectId, true);
      return;
    }
    const q = prune(projectId);
    if (!q) return;
    const items = [...q.values()];
    running.set(projectId, false);
    void services
      .tell(projectId, tellLine(items))
      .catch((e: unknown): TellResult => ({ typed: false, reason: String(e), textTyped: false }))
      .then((r) => {
        const again = running.get(projectId) === true;
        running.delete(projectId);
        if (disposed) return;
        const left = queue.get(projectId);
        if (r.typed || r.textTyped) {
          // Told (or in the prompt): those versions are done; a newer answer that came meanwhile stays.
          for (const a of items) if (left?.get(a.id)?.version === a.version) left.delete(a.id);
          if (left && left.size === 0) drop(projectId);
        }
        if (!queue.has(projectId)) return;
        if (again) attempt(projectId);
        else schedule(projectId);
      });
  };

  const sync = () => {
    if (disposed) return;
    const s = decisions.getState();
    for (const projectId of [...known.keys()])
      if (!s.byProject[projectId]) {
        known.delete(projectId);
        drop(projectId);
      }
    const enabled = services.enabled();
    for (const [projectId, p] of Object.entries(s.byProject)) {
      if (p.kind !== "ready" || p.summary.unavailable) continue;
      let k = known.get(projectId);
      if (!k) {
        // The baseline: what is answered now is not news.
        k = new Map(p.summary.entries.map((e) => [e.id, e.activeVersion ?? 0]));
        known.set(projectId, k);
        continue;
      }
      for (const e of p.summary.entries) {
        const version = e.activeVersion ?? 0;
        if (version <= (k.get(e.id) ?? 0)) continue;
        // Not (yet) Kodare's: an external answer is not told; a Kodare record that comes a moment after the file
        // (the derivation may run in between) is taken when it shows.
        if (e.provenance !== "kodare" || e.status !== "answered") continue;
        k.set(e.id, version);
        if (!enabled || e.used) continue;
        let q = queue.get(projectId);
        if (!q) queue.set(projectId, (q = new Map()));
        q.set(e.id, { id: e.id, version, auto: e.answeredBy === "claude_auto" && version === 1 });
      }
      if (queue.has(projectId)) attempt(projectId);
    }
  };

  const unsubscribe = decisions.subscribe(sync);
  sync();

  return {
    poke(projectId) {
      if (queue.has(projectId)) attempt(projectId);
    },
    waiting(projectId) {
      return [...(queue.get(projectId)?.values() ?? [])].sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      );
    },
    dispose() {
      disposed = true;
      unsubscribe();
      for (const id of [...queue.keys()]) drop(id);
      known.clear();
    },
  };
}
