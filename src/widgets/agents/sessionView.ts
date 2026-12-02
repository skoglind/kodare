// A project's Claude Code sessions as the Agents widget and the statusbar show them (T-INV-53; WB-11, WB-13).
//
// Two sources describe the same sessions: `claude agents --json` (every session, polled every 15–60 s) and the hook
// status of the project's own Claude terminal (that one session, within 1–2 s). The row whose session id is the
// hooks' session is "this project's Claude terminal" and shows the hooks' state; when the CLI has not listed that
// session yet (a fresh start between two polls), it is added from the hooks. So the list, the header count and the
// statusbar agree with the Claude widget. Nothing else is inferred: other rows show the CLI's words verbatim.
//
// Rows are ordered by what they need from you: asking, waiting, busy, the rest, finished; the CLI's order within.
import type { AgentSession, ClaudeStatus } from "../../ipc/types";

/** How a row's state is shown (the chip's colour and icon): amber asking, blue waiting, as the Claude widget's pill. */
export type AgentTone = "asking" | "waiting" | "busy" | "other" | "done";

export interface SessionView {
  session: AgentSession;
  /** The session of this project's Claude terminal (the hooks' session id). */
  own: boolean;
  /** Not in the `claude agents` list (yet): known from the hooks only. */
  hookOnly: boolean;
  /** The state as shown, e.g. "waiting for you", "busy", "working (waiting for permission)". */
  state: string;
  tone: AgentTone;
}

/** The hooks' status while it speaks for a running Claude Code: a session id and a state of its own. */
export function liveHook(hook: ClaudeStatus | null | undefined): ClaudeStatus | null {
  return hook &&
    hook.sessionId !== null &&
    (hook.state === "idle" || hook.state === "busy" || hook.state === "asking")
    ? hook
    : null;
}

/** The hooks' state in the words of the Claude widget and the tab marker. */
function hookState(hook: ClaudeStatus): { state: string; tone: AgentTone } {
  switch (hook.state) {
    case "asking":
      return { state: "asking you", tone: "asking" };
    case "busy":
      return { state: "busy", tone: "busy" };
    default:
      // Idle after a turn waits for you; idle just after the start is no news.
      return hook.event !== null && hook.event !== "SessionStart"
        ? { state: "waiting for you", tone: "waiting" }
        : { state: "idle", tone: "other" };
  }
}

/** The CLI's state (a background job's `state`, an interactive session's `status`), verbatim, and its tone. */
function cliState(s: AgentSession, finished: boolean): { state: string; tone: AgentTone } {
  const word = s.state ?? s.status;
  const state = `${word ?? "state unknown"}${s.waitingFor !== null ? ` (waiting for ${s.waitingFor})` : ""}`;
  if (finished) return { state, tone: "done" };
  const st = (word ?? "").toLowerCase();
  if (s.waitingFor !== null || st === "waiting") return { state, tone: "waiting" };
  if (st === "busy" || st === "working" || st === "running") return { state, tone: "busy" };
  return { state, tone: "other" };
}

const RANK: Record<AgentTone, number> = { asking: 0, waiting: 1, busy: 2, other: 3, done: 4 };

const EMPTY: AgentSession = {
  id: null,
  sessionId: null,
  pid: null,
  cwd: null,
  kind: null,
  startedAt: null,
  name: null,
  state: null,
  status: null,
  waitingFor: null,
  projects: [],
  canonicalCwd: null,
};

/**
 * The sessions of project `projectId` in `sessions`, with the hook status of its Claude terminal laid over its own
 * session (added when the list lacks it, unless `finished` says the list is of finished ones only), ordered by need.
 * `finished(s)`: a session the live list no longer has (shown from the `--all` list).
 */
export function sessionViews(
  sessions: readonly AgentSession[],
  projectId: string,
  hook: ClaudeStatus | null | undefined,
  finished: (s: AgentSession) => boolean = () => false,
): SessionView[] {
  const live = liveHook(hook);
  const ownId = hook?.sessionId ?? null;
  const views: SessionView[] = sessions
    .filter((s) => s.projects.includes(projectId))
    .map((session) => {
      const own = ownId !== null && session.sessionId === ownId;
      const done = finished(session);
      return {
        session,
        own,
        hookOnly: false,
        ...(own && live ? hookState(live) : cliState(session, done && !(own && live))),
      };
    });
  if (live && !views.some((v) => v.own))
    views.unshift({
      session: { ...EMPTY, sessionId: live.sessionId, projects: [projectId] },
      own: true,
      hookOnly: true,
      ...hookState(live),
    });
  // A stable sort: the CLI's order within one rank.
  return views
    .map((v, i) => ({ v, i }))
    .sort((a, b) => RANK[a.v.tone] - RANK[b.v.tone] || a.i - b.i)
    .map(({ v }) => v);
}

/** The statusbar's numbers: sessions busy, and sessions waiting for you (asking or waiting). */
export function toneCounts(views: readonly SessionView[]): { busy: number; waiting: number } {
  let busy = 0;
  let waiting = 0;
  for (const v of views) {
    if (v.tone === "busy") busy += 1;
    else if (v.tone === "asking" || v.tone === "waiting") waiting += 1;
  }
  return { busy, waiting };
}

/** Whether an id can be put in a shell command as it is (Claude Code's ids are UUIDs). */
export const shellSafeId = (id: string): boolean => /^[A-Za-z0-9._-]{1,200}$/.test(id);
