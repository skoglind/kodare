// The Activity stream (REQ-ACT-01, -02, AC-M12-03, T-M12-02): Git commits (read from Git) and the events Kodare
// stored (its own actions and session observations) merged into one list, newest first. Every row says its source;
// session observations carry the time Kodare saw them ("observed …"), never an exact event time. No row holds text
// Kodare or an AI wrote: commits show Git's subject and author, events their recorded facts (a path, an issue key and
// status, a decision ID, a repository and number, a session's id and state). A session's name is not shown: Claude
// Code may have generated it.
//
// T-INV-54 (DEC-000014 `activity_events`, WB-14..17): decisions created and closed, replies / resolves / comments sent
// to GitHub, Jira comments and Explorer renames, moves and trashes; a row names what it opens (a file, a commit, a
// decision, a pull request, a Jira issue); a run of one session's state changes is folded into one row; rows are
// grouped by day, with relative times today and absolute ones in the tooltip (D-196).
import type { ActivityEvent, ActivityView } from "../../ipc/types";
import { validDecisionId } from "../../state/decisions";
import { validHash, validIssueKey, validRepo } from "../../state/documents";
import { visible } from "../git/visible";
import { ageText } from "../WidgetFrame";

export type StreamSource = "git" | "kodare" | "session";

export const SOURCE_LABELS: Record<StreamSource, string> = {
  git: "Git",
  kodare: "Kodare",
  session: "Claude Code",
};

/** What a row opens. */
export type RowTarget =
  | { kind: "file"; path: string }
  | { kind: "commit"; hash: string }
  | { kind: "decision"; id: string }
  | { kind: "pr"; repo: string; number: number }
  | { kind: "jira"; key: string };

/** One session state change (`session.changed`), the part a fold reads. */
export interface SessionChange {
  session: string;
  from: string;
  to: string;
}

export interface StreamRow {
  key: string;
  /** Milliseconds since the epoch (a fold: its newest change). */
  ts: number;
  source: StreamSource;
  text: string;
  /** A session observation: the time is when Kodare observed it. */
  observed: boolean;
  /** What the row opens; null: nothing (it can still be copied). */
  target: RowTarget | null;
  /** Shown in front of the text (a commit's hash). */
  ref: string | null;
  /** A session state change, which consecutive ones of the same session fold (WB-15). */
  change?: SessionChange;
  /** A fold of consecutive state changes of one session: its rows, newest first. */
  folded?: StreamRow[];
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

/** A recorded path, raw (for opening and copying), when it is one. */
const rawPath = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** A decision ID the row can open. */
const decisionTarget = (v: unknown): RowTarget | null =>
  typeof v === "string" && validDecisionId(v) ? { kind: "decision", id: v } : null;

/** A pull request the row can open. */
function prTarget(d: Record<string, unknown>): RowTarget | null {
  const repo = d.repo;
  const number = d.number;
  return typeof repo === "string" &&
    validRepo(repo) &&
    typeof number === "number" &&
    Number.isSafeInteger(number) &&
    number > 0
    ? { kind: "pr", repo, number }
    : null;
}

/** "owner/name#12", or what is known of it. */
function prName(d: Record<string, unknown>): string {
  const repo = str(d.repo);
  const number = typeof d.number === "number" ? `#${d.number}` : "";
  return repo === null ? "a pull request" : `${repo}${number}`;
}

const jiraTarget = (v: unknown): RowTarget | null =>
  typeof v === "string" && validIssueKey(v) ? { kind: "jira", key: v } : null;

/** A rename's or move's row opens the path it ended at, when that is a file of the project. */
function movedTo(d: Record<string, unknown>): RowTarget | null {
  const to = rawPath(d.to);
  return to === null || d.folder === true || d.root === "aiWorkspace"
    ? null
    : { kind: "file", path: to };
}

/** What a stored event says, from its recorded facts only, and what its row opens. */
export function describeEvent(e: ActivityEvent): {
  text: string;
  target: RowTarget | null;
  change?: SessionChange;
} {
  const d = e.data ?? {};
  // A file of the AI workspace outside the project (T-M5-02): named, but not opened as a project path.
  const where = d.root === "aiWorkspace" ? " in the AI workspace" : "";
  switch (e.kind) {
    case "document.saved": {
      const path = rawPath(d.path);
      const text = `Saved ${path === null ? "a document" : visible(path)}${where}`;
      return { text, target: path !== null && where === "" ? { kind: "file", path } : null };
    }
    case "file.renamed":
    case "file.moved": {
      const what = `${d.folder === true ? "folder " : ""}${str(d.path) ?? "an entry"}`;
      const verb = e.kind === "file.renamed" ? "Renamed" : "Moved";
      const to = str(d.to);
      return {
        text: `${verb} ${what}${to === null ? "" : ` to ${to}`}${where}`,
        target: movedTo(d),
      };
    }
    case "file.trashed": {
      const what = `${d.folder === true ? "folder " : ""}${str(d.path) ?? "an entry"}`;
      return { text: `Moved ${what} to the trash${where}`, target: null };
    }
    case "jira.transition": {
      const key = str(d.key) ?? "an issue";
      const to = str(d.to);
      return {
        text: to
          ? `Moved ${key} to ${to}`
          : `Moved ${key} (transition ${str(d.transition) ?? "?"})`,
        target: jiraTarget(d.key),
      };
    }
    case "jira.commented":
      return { text: `Commented on ${str(d.key) ?? "an issue"}`, target: jiraTarget(d.key) };
    case "github.replied":
      return { text: `Replied in a review thread on ${prName(d)}`, target: prTarget(d) };
    case "github.resolved":
      return {
        text: `${d.resolved === false ? "Unresolved" : "Resolved"} a review thread on ${prName(d)}`,
        target: prTarget(d),
      };
    case "github.commented":
      return { text: `Commented on ${prName(d)}`, target: prTarget(d) };
    case "initialization.delivered":
      // TASK-000073 (D-085): the line reached Claude Code, or started it.
      return {
        text:
          d.how === "started"
            ? "Initialization: Claude Code started with Kodare's line"
            : d.how === "copied"
              ? "Initialization: the line was copied to paste into Claude Code"
              : "Initialization: the line was sent to Claude Code",
        target: null,
      };
    case "decision.created":
      return {
        text: `Decision created: ${str(d.decisionId) ?? "a decision"}`,
        target: decisionTarget(d.decisionId),
      };
    case "decision.closed": {
      const id = str(d.decisionId) ?? "a decision";
      const by = str(d.supersededBy);
      const text =
        d.status === "superseded"
          ? `Decision superseded: ${id}${by === null ? "" : ` by ${by}`}`
          : `Decision withdrawn: ${id}`;
      return { text, target: decisionTarget(d.decisionId) };
    }
    case "decision.answered": {
      // An answer given in Kodare (T-DEC-05): version 1 is the answer, a higher version a correction (D-158).
      const id = str(d.decisionId) ?? "a decision";
      const target = decisionTarget(d.decisionId);
      const version = typeof d.answerVersion === "number" ? d.answerVersion : null;
      const correction = version !== null && version > 1 ? ` (correction, version ${version})` : "";
      // Claude's proposal committed after the countdown (auto mode, D-165, T-M6-04).
      if (typeof d.autoCountdownSeconds === "number")
        return {
          text: `Decision answered automatically by Claude Code: ${id} (proposal accepted after ${d.autoCountdownSeconds} s)`,
          target,
        };
      return { text: `Decision answered: ${id}${correction}`, target };
    }
    case "session.appeared": {
      const state = sessionState(d);
      return {
        text: `Session ${sessionRef(d)} appeared${state ? ` (${state})` : ""}`,
        target: null,
      };
    }
    case "session.changed": {
      const before = (d.before ?? {}) as Record<string, unknown>;
      const change = {
        session: sessionRef(d),
        from: sessionState(before) ?? "?",
        to: sessionState(d) ?? "?",
      };
      return {
        text: `Session ${change.session}: ${change.from} → ${change.to}`,
        target: null,
        change,
      };
    }
    case "session.disappeared":
      return { text: `Session ${sessionRef(d)} ended`, target: null };
    default:
      return { text: visible(e.kind), target: null };
  }
}

/**
 * Where the stream starts when Git has more commits than were read (F-M12-R-03): the oldest commit read. Older
 * stored events are left out there too, so the stream never reads as "no commits happened" below it. Null: no limit.
 */
export function streamStart(view: ActivityView): number | null {
  if (view.git?.kind !== "commits" || !view.git.more || view.git.commits.length === 0) return null;
  return Math.min(...view.git.commits.map((c) => c.time * 1000));
}

/** The merged stream, newest first (equal times: commits first, then stored order reversed). */
export function streamRows(view: ActivityView): StreamRow[] {
  const rows: StreamRow[] = [];
  const start = streamStart(view);
  if (view.git?.kind === "commits")
    view.git.commits.forEach((c) =>
      rows.push({
        key: `git:${c.hash}`,
        ts: c.time * 1000,
        source: "git",
        text: `${visible(c.subject)} — ${visible(c.author)}`,
        observed: false,
        target: validHash(c.hash) ? { kind: "commit", hash: c.hash } : null,
        ref: c.hash,
      }),
    );
  // Keys that stay with their event when older events drop off the front of the list: its time, kind and how many
  // equal ones came before it.
  const seen = new Map<string, number>();
  view.events.forEach((e) => {
    if (start !== null && e.ts < start) return;
    const { text, target, change } = describeEvent(e);
    const base = `event:${e.ts}:${e.source}:${e.kind}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    rows.push({
      key: `${base}:${n}`,
      ts: e.ts,
      source: e.source === "session" ? "session" : "kodare",
      text,
      observed: e.source === "session",
      target,
      ref: null,
      ...(change ? { change } : {}),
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

/** A run this long or longer of one session's consecutive state changes is folded into one row (WB-15). */
export const FOLD_AT = 3;

/** The text of a fold: "Session ab12: busy ⇄ idle ×12, now idle" (at most three states named). */
export function foldText(members: readonly StreamRow[]): string {
  const changes = members.map((m) => m.change!);
  const newest = changes[0]!;
  const states: string[] = [];
  for (const c of [...changes].reverse())
    for (const s of [c.from, c.to]) if (!states.includes(s)) states.push(s);
  const what =
    states.length <= 3
      ? `${states.join(" ⇄ ")} ×${changes.length}`
      : `${changes.length} state changes`;
  return `Session ${newest.session}: ${what}, now ${newest.to}`;
}

/** `rows` (newest first) with every run of FOLD_AT or more consecutive state changes of one session in one row. */
export function foldSessions(rows: readonly StreamRow[]): StreamRow[] {
  const out: StreamRow[] = [];
  let run: StreamRow[] = [];
  const flush = () => {
    if (run.length >= FOLD_AT)
      out.push({
        // Keyed by its oldest change: an open fold stays open while newer changes join it.
        key: `fold:${run[run.length - 1]!.key}`,
        ts: run[0]!.ts,
        source: "session",
        text: foldText(run),
        observed: true,
        target: null,
        ref: null,
        folded: run,
      });
    else out.push(...run);
    run = [];
  };
  for (const r of rows) {
    if (r.change && run.length > 0 && run[0]!.change!.session === r.change.session) {
      run.push(r);
      continue;
    }
    flush();
    if (r.change) run.push(r);
    else out.push(r);
  }
  flush();
  return out;
}

const pad = (n: number) => String(n).padStart(2, "0");
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** The local day of `ts` as a key ("2026-11-27"). */
export function dayKey(ts: number): string {
  const t = new Date(ts);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

/** A day heading: "Today", "Yesterday", "Thursday 26 November" (with the year when it is not this one's). */
export function dayHeading(ts: number, now: Date = new Date()): string {
  if (dayKey(ts) === dayKey(now.getTime())) return "Today";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayKey(ts) === dayKey(yesterday.getTime())) return "Yesterday";
  const t = new Date(ts);
  const year = t.getFullYear() === now.getFullYear() ? "" : ` ${t.getFullYear()}`;
  return `${WEEKDAYS[t.getDay()]} ${t.getDate()} ${MONTHS[t.getMonth()]}${year}`;
}

/** "YYYY-MM-DD HH:MM", local time. */
export function absoluteTime(ts: number): string {
  const t = new Date(ts);
  return `${dayKey(ts)} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

/** "HH:MM" today, "YYYY-MM-DD HH:MM" before; "observed …" for an observation (REQ-ACT-02). */
export function timeText(ts: number, observed: boolean, now: Date = new Date()): string {
  const t = new Date(ts);
  const when =
    dayKey(ts) === dayKey(now.getTime())
      ? `${pad(t.getHours())}:${pad(t.getMinutes())}`
      : absoluteTime(ts);
  return observed ? `observed ${when}` : when;
}

/**
 * A row's time under its day heading (D-196, WA-38): relative today ("5 min ago"), the clock time on earlier days;
 * "observed …" for an observation (REQ-ACT-02). The tooltip has the absolute time (a fold: its first and last).
 */
export function rowTime(row: StreamRow, now: number): { text: string; title: string } {
  const today = dayKey(row.ts) === dayKey(now);
  const t = new Date(row.ts);
  const when = today
    ? ageText(Math.max(0, now - row.ts))
    : `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const oldest = row.folded?.[row.folded.length - 1];
  const span = oldest
    ? `${absoluteTime(oldest.ts)} – ${absoluteTime(row.ts)}`
    : absoluteTime(row.ts);
  return row.observed
    ? { text: `observed ${when}`, title: `${span}, when Kodare observed it (not the exact time)` }
    : { text: when, title: span };
}

/** Rows grouped by local day, in their order (newest first). */
export function byDay(
  rows: readonly StreamRow[],
): { day: string; ts: number; rows: StreamRow[] }[] {
  const out: { day: string; ts: number; rows: StreamRow[] }[] = [];
  for (const r of rows) {
    const day = dayKey(r.ts);
    const last = out[out.length - 1];
    if (last && last.day === day) last.rows.push(r);
    else out.push({ day, ts: r.ts, rows: [r] });
  }
  return out;
}

/** What a row's "Copy …" entry puts on the clipboard (`text`), its menu label and how the notice names it. */
export function copyOf(target: RowTarget): { text: string; label: string; what: string } {
  switch (target.kind) {
    case "file":
      return { text: target.path, label: "Copy path", what: "the path" };
    case "commit":
      return { text: target.hash, label: "Copy hash", what: `the hash ${target.hash}` };
    case "decision":
      return { text: target.id, label: "Copy ID", what: `the ID ${target.id}` };
    case "pr": {
      const name = `${target.repo}#${target.number}`;
      return { text: name, label: "Copy name", what: name };
    }
    case "jira":
      return { text: target.key, label: "Copy key", what: `the key ${target.key}` };
  }
}

/** What opening a row does, in words (its tooltip and menu entry). */
export function openWord(target: RowTarget): string {
  switch (target.kind) {
    case "file":
      return "Open the file";
    case "commit":
      return "Open the commit";
    case "decision":
      return "Open the decision";
    case "pr":
      return "Open the pull request";
    case "jira":
      return "Open the issue";
  }
}
