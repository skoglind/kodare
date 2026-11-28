// The Activity stream (REQ-ACT-01, -02, AC-M12-03, T-M12-02): Git commits (read from Git) and the events Kodare
// stored (its own actions and session observations) merged into one list, newest first. Every row says its source;
// session observations carry the time Kodare saw them ("observed HH:MM"), never an exact event time. No row holds
// text Kodare or an AI wrote: commits show Git's subject and author, events their recorded facts (a path, an issue
// key and status, a session's id and state). A session's name is not shown: Claude Code may have generated it.
import type { ActivityEvent, ActivityView } from "../../ipc/types";
import { validDecisionId } from "../../state/decisions";
import { visible } from "../git/visible";

export type StreamSource = "git" | "kodare" | "session";

export const SOURCE_LABELS: Record<StreamSource, string> = {
  git: "Git",
  kodare: "Kodare",
  session: "Claude Code",
};

export interface StreamRow {
  key: string;
  /** Milliseconds since the epoch. */
  ts: number;
  source: StreamSource;
  text: string;
  /** A session observation: the time is when Kodare observed it. */
  observed: boolean;
  /** A project file the row can open (a saved document). */
  path: string | null;
  /** A decision the row can open (an answer, T-M7-05). */
  decision: string | null;
  /** Shown in front of the text (a commit's hash). */
  ref: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? visible(v) : null);

/** A session's short id: the background job id, else the start of the session id. */
function sessionRef(d: Record<string, unknown>): string {
  const id = str(d.id) ?? str(d.sessionId)?.slice(0, 8);
  return id ?? "?";
}

function sessionState(d: Record<string, unknown>): string | null {
  return str(d.state) ?? str(d.status);
}

/** What a stored event says, from its recorded facts only. */
export function describeEvent(e: ActivityEvent): {
  text: string;
  path: string | null;
  /** The decision it is about, when its id is a valid one (the row opens it). */
  decision?: string;
} {
  const d = e.data ?? {};
  switch (e.kind) {
    case "document.saved": {
      const path = typeof d.path === "string" && d.path !== "" ? d.path : null;
      // A file of the AI workspace outside the project (T-M5-02): named, but not opened as a project path.
      if (d.root === "aiWorkspace")
        return {
          text: `Saved ${path === null ? "a document" : visible(path)} in the AI workspace`,
          path: null,
        };
      return { text: `Saved ${path === null ? "a document" : visible(path)}`, path };
    }
    case "jira.transition": {
      const key = str(d.key) ?? "an issue";
      const to = str(d.to);
      return {
        text: to
          ? `Moved ${key} to ${to}`
          : `Moved ${key} (transition ${str(d.transition) ?? "?"})`,
        path: null,
      };
    }
    case "decision.answered": {
      // An answer given in Kodare (T-DEC-05): version 1 is the answer, a higher version a correction (D-158).
      const id = str(d.decisionId) ?? "a decision";
      const decision =
        typeof d.decisionId === "string" && validDecisionId(d.decisionId)
          ? { decision: d.decisionId }
          : {};
      const version = typeof d.answerVersion === "number" ? d.answerVersion : null;
      const correction = version !== null && version > 1 ? ` (correction, version ${version})` : "";
      // Claude's proposal committed after the countdown (auto mode, D-165, T-M6-04).
      if (typeof d.autoCountdownSeconds === "number")
        return {
          text: `Decision answered automatically by Claude Code: ${id} (proposal accepted after ${d.autoCountdownSeconds} s)`,
          path: null,
          ...decision,
        };
      return { text: `Decision answered: ${id}${correction}`, path: null, ...decision };
    }
    case "session.appeared": {
      const state = sessionState(d);
      return { text: `Session ${sessionRef(d)} appeared${state ? ` (${state})` : ""}`, path: null };
    }
    case "session.changed": {
      const before = (d.before ?? {}) as Record<string, unknown>;
      return {
        text: `Session ${sessionRef(d)}: ${sessionState(before) ?? "?"} → ${sessionState(d) ?? "?"}`,
        path: null,
      };
    }
    case "session.disappeared":
      return { text: `Session ${sessionRef(d)} ended`, path: null };
    default:
      return { text: visible(e.kind), path: null };
  }
}

/** The merged stream, newest first (equal times: commits first, then stored order reversed). */
/**
 * Where the stream starts when Git has more commits than were read (F-M12-R-03): the oldest commit read. Older
 * stored events are left out there too, so the stream never reads as "no commits happened" below it. Null: no limit.
 */
export function streamStart(view: ActivityView): number | null {
  if (view.git?.kind !== "commits" || !view.git.more || view.git.commits.length === 0) return null;
  return Math.min(...view.git.commits.map((c) => c.time * 1000));
}

export function streamRows(view: ActivityView): StreamRow[] {
  const rows: StreamRow[] = [];
  const start = streamStart(view);
  if (view.git?.kind === "commits")
    view.git.commits.forEach((c, i) =>
      rows.push({
        key: `git:${i}:${c.hash}`,
        ts: c.time * 1000,
        source: "git",
        text: `${visible(c.subject)} — ${visible(c.author)}`,
        observed: false,
        path: null,
        decision: null,
        ref: c.hash,
      }),
    );
  view.events.forEach((e, i) => {
    if (start !== null && e.ts < start) return;
    const { text, path, decision = null } = describeEvent(e);
    rows.push({
      key: `event:${i}`,
      ts: e.ts,
      source: e.source === "session" ? "session" : "kodare",
      text,
      observed: e.source === "session",
      path,
      decision,
      ref: null,
    });
  });
  const order = (r: StreamRow) => (r.source === "git" ? 0 : 1);
  // Stable sort: commits keep Git's order, events are reversed to newest first by their index.
  const index = new Map(rows.map((r, i) => [r, i]));
  return rows.sort(
    (a, b) =>
      b.ts - a.ts ||
      order(a) - order(b) ||
      (a.source === "git" ? index.get(a)! - index.get(b)! : index.get(b)! - index.get(a)!),
  );
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "HH:MM" today, "YYYY-MM-DD HH:MM" before; "observed …" for an observation (REQ-ACT-02). */
export function timeText(ts: number, observed: boolean, now: Date = new Date()): string {
  const t = new Date(ts);
  const hm = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const sameDay =
    t.getFullYear() === now.getFullYear() &&
    t.getMonth() === now.getMonth() &&
    t.getDate() === now.getDate();
  const when = sameDay
    ? hm
    : `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${hm}`;
  return observed ? `observed ${when}` : when;
}
