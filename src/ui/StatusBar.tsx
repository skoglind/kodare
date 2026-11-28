// The statusbar (REQ-SB-01..03, AC-M9-14, -15): a permanent compact bar along the bottom edge, below the project
// tabs, visible in every configuration. Fields: the active project's Git branch and clean / dirty (from the project's
// shared Git source: no requests of its own) and the local time (minute resolution, one timer aligned to the minute).
// A field whose source is unavailable is omitted or shows "N/A". Further fields: Claude Code sessions in the project
// (M10) and Claude usage from the statusline hook's snapshot (M13). At the far right: Kodare's own version
// YY.Q.BBBB (T-UI-02, T-UI-03), outside the centred fields.
import { useEffect, useState, useSyncExternalStore } from "react";
import { APP_BUILD, buildDetails, buildText, type AppBuild } from "../appBuild";
import type { AgentsList, GitStatus, UsageSnapshot } from "../ipc/types";
import { visible } from "../widgets/git/visible";
import { viewOf, type Source, type SourceState } from "../state/sources";

export interface StatusBarProps {
  /** The active project's Git source; null when no project is open (or there is no source). */
  git: Source<GitStatus> | null;
  /** The shared Claude Code sessions source and the active project (T-M10-06); no field without them. */
  agents?: Source<AgentsList> | null;
  projectId?: string | null;
  /** Claude usage from the statusline hook's snapshot (T-M13-03); no field without the source. */
  usage?: Source<UsageSnapshot | null> | null;
  /** Kodare's build (T-UI-02); the one fixed at build time unless a test passes its own. */
  build?: AppBuild;
}

/** Busy and waiting sessions of project `projectId` (as reported; other states are not counted). */
export function agentCounts(
  list: AgentsList,
  projectId: string,
): { busy: number; waiting: number } {
  if (list.kind !== "sessions") return { busy: 0, waiting: 0 };
  let busy = 0;
  let waiting = 0;
  for (const s of list.sessions) {
    if (!s.projects.includes(projectId)) continue;
    const st = (s.status ?? s.state ?? "").toLowerCase();
    if (s.waitingFor !== null || st === "waiting") waiting += 1;
    else if (st === "busy" || st === "working" || st === "running") busy += 1;
  }
  return { busy, waiting };
}

const EMPTY_AGENTS: SourceState<AgentsList> = {
  data: null,
  updatedAt: null,
  error: null,
  loading: false,
};

/** "Claude: N busy · M waiting" for the active project, "–" while its sessions are neither; no field while the
 * project has no Claude Code session (J14); "N/A" without the CLI (AC-M10-08). */
function AgentsField({ source, projectId }: { source: Source<AgentsList>; projectId: string }) {
  const state = useSyncExternalStore(source.store.subscribe, source.store.getState);
  // The statusbar is a consumer of the shared source (one CLI call per interval for everything shown).
  useEffect(() => source.show(), [source]);
  const view = viewOf(state ?? EMPTY_AGENTS);
  if (view.kind === "loading") return null;
  if (view.kind === "error" || view.data.kind === "cliMissing")
    return (
      <span
        className="statusbar__field"
        title={view.kind === "error" ? `Claude Code: ${view.message}` : "Claude Code was not found"}
      >
        Claude: N/A
      </span>
    );
  // Only while Claude Code runs in the project (J14 (c), D-137): no session, no field.
  if (!view.data.sessions.some((s) => s.projects.includes(projectId))) return null;
  const { busy, waiting } = agentCounts(view.data, projectId);
  const text =
    busy + waiting === 0
      ? "Claude: –"
      : `Claude: ${[busy > 0 ? `${busy} busy` : null, waiting > 0 ? `${waiting} waiting` : null]
          .filter(Boolean)
          .join(" · ")}`;
  return (
    <span
      className={`statusbar__field${view.stale ? " statusbar__field--stale" : ""}`}
      title="Claude Code sessions in this project"
    >
      {text}
    </span>
  );
}

const pct = (n: number | null | undefined) =>
  n === null || n === undefined ? "?" : `${Math.round(n)}%`;

/** "HH:MM" today, "Ddd HH:MM" within six days, else "D Mon HH:MM" (a weekday alone would be ambiguous). */
function whenText(ms: number, now: Date): string {
  const d = new Date(ms);
  if (d.toDateString() === now.toDateString()) return clockText(d);
  const days = Math.abs(ms - now.getTime()) / 86_400_000;
  return days < 6
    ? `${d.toLocaleDateString(undefined, { weekday: "short" })} ${clockText(d)}`
    : `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${clockText(d)}`;
}

/** What the usage field says (AC-M13-04): "5h N% · 7d M%", its hover text and whether it is stale (captured before
 * a window it reports has reset: its number may be outdated; each window on its own, F-M13-R-10). Null: no snapshot
 * (N/A). The limits are the account's, not one session's or project's (H7, T-HOOK-02): the hover says so. */
export function usageText(
  s: UsageSnapshot | null,
  now: Date,
): { text: string; title: string; stale: boolean } | null {
  if (!s || (!s.fiveHour && !s.sevenDay)) return null;
  const parts = [
    s.fiveHour ? `5h ${pct(s.fiveHour.usedPercentage)}` : null,
    s.sevenDay ? `7d ${pct(s.sevenDay.usedPercentage)}` : null,
  ].filter(Boolean);
  const resetMs = (w: UsageSnapshot["fiveHour"]) =>
    w && w.resetsAt !== null ? w.resetsAt * 1000 : null;
  const five = resetMs(s.fiveHour);
  const seven = resetMs(s.sevenDay);
  const passed = (reset: number | null) =>
    reset !== null && now.getTime() > reset && s.capturedAt < reset;
  const staleFive = passed(five);
  const staleSeven = passed(seven);
  const stale = staleFive || staleSeven;
  const minutes = Math.max(0, Math.round((now.getTime() - s.capturedAt) / 60_000));
  const age =
    minutes < 1
      ? "just now"
      : minutes < 60
        ? `${minutes} min ago`
        : minutes < 24 * 60
          ? `${Math.floor(minutes / 60)} h ${minutes % 60} min ago`
          : `${Math.floor(minutes / (24 * 60))} d ago`;
  const title = [
    `Claude usage limits (account-wide: all your Claude sessions, not this project's), from Claude Code's statusline ${age} (${whenText(s.capturedAt, now)})`,
    five !== null ? `5-hour window resets ${whenText(five, now)}` : null,
    seven !== null ? `7-day window resets ${whenText(seven, now)}` : null,
    staleFive ? "The 5-hour window has reset since: its number is older than it" : null,
    staleSeven ? "The 7-day window has reset since: its number is older than it" : null,
  ]
    .filter(Boolean)
    .join("\n");
  return { text: parts.join(" · "), title, stale };
}

function UsageField({ source, now }: { source: Source<UsageSnapshot | null>; now: Date }) {
  const state = useSyncExternalStore(source.store.subscribe, source.store.getState);
  useEffect(() => source.show(), [source]);
  // A null snapshot is an answer ("none yet"), not a missing one: shown as N/A once the first answer came.
  if (state.updatedAt === null && state.error === null) return null;
  const u = usageText(state.data, now);
  if (!u)
    return (
      <span
        className="statusbar__field"
        title="Claude usage: no data yet. Install the usage hook in Settings (Claude usage); it needs a Claude subscription plan (Pro, Max, Team, …) and an interactive Claude Code session."
      >
        Usage N/A
      </span>
    );
  return (
    <span
      className={`statusbar__field${u.stale ? " statusbar__field--stale" : ""}`}
      title={u.title}
    >
      {u.text}
    </span>
  );
}

/** HH:MM in local time. */
export const clockText = (d: Date): string =>
  `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** The time, updated at each minute boundary by one timer (no per-second polling). */
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      const at = new Date();
      const wait = 60_000 - (at.getSeconds() * 1000 + at.getMilliseconds());
      timer = setTimeout(() => {
        setNow(new Date());
        arm();
      }, wait);
    };
    arm();
    return () => clearTimeout(timer);
  }, []);
  return now;
}

const EMPTY: SourceState<GitStatus> = { data: null, updatedAt: null, error: null, loading: false };
const noSubscribe = () => () => undefined;

function GitField({ source }: { source: Source<GitStatus> | null }) {
  const state = useSyncExternalStore(
    source?.store.subscribe ?? noSubscribe,
    source ? source.store.getState : () => EMPTY,
  );
  // The statusbar is a consumer: the source runs while it shows the active project's field.
  useEffect(() => source?.show(), [source]);
  if (!source) return null;
  const view = viewOf(state);
  if (view.kind === "loading") return null;
  if (view.kind === "error")
    return (
      <span className="statusbar__field" title={`Git: ${view.message}`}>
        Git N/A
      </span>
    );
  const g = view.data;
  // Not a repository, or no git: no field (REQ-SB-03).
  if (g.kind !== "repository") return null;
  const dirty = g.staged + g.unstaged + g.untracked + g.conflicted > 0;
  const name = visible(g.branch ?? `detached ${g.head ?? ""}`.trim());
  return (
    <span
      className={`statusbar__field statusbar__git${view.stale ? " statusbar__field--stale" : ""}`}
      title={`${name}: ${dirty ? "uncommitted changes" : "clean"}${view.stale ? " (could not refresh)" : ""}`}
    >
      <span aria-hidden="true">⎇ </span>
      {name}
      <span className={dirty ? "statusbar__dirty" : "statusbar__clean"}>{dirty ? " ●" : " ✓"}</span>
      <span className="visually-hidden">{dirty ? ", uncommitted changes" : ", clean"}</span>
    </span>
  );
}

export function StatusBar({ git, agents, projectId, usage, build = APP_BUILD }: StatusBarProps) {
  const now = useMinuteClock();
  return (
    <footer className="statusbar" aria-label="Status bar">
      {/* As wide as the build field, so the fields between them stay centred. */}
      <span className="statusbar__spacer" aria-hidden="true" />
      <GitField source={git} />
      {agents && projectId && <AgentsField source={agents} projectId={projectId} />}
      {usage && <UsageField source={usage} now={now} />}
      <time className="statusbar__field statusbar__clock" dateTime={now.toISOString()}>
        {clockText(now)}
      </time>
      <span className="statusbar__build" title={buildDetails(build)}>
        {buildText(build)}
      </span>
    </footer>
  );
}
