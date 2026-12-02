// The statusbar (REQ-SB-01..03, AC-M9-14, -15): a permanent compact bar along the bottom edge, below the project
// tabs, visible in every configuration. Fields: the active project's Git branch and clean / dirty (from the project's
// shared Git source: no requests of its own) and the local time (minute resolution, one timer aligned to the minute).
// A field whose source is unavailable is omitted or shows "N/A". Further fields: Claude Code sessions in the project
// (M10; the project's Claude terminal counted as its hooks say, as in the Agents widget, T-INV-53) and Claude usage
// from the statusline hook's snapshot (M13). Claude Code asking or waiting for you in a
// background project (T-INV-19, WB-01): "Claude: asking in <project>", also announced to screen readers. At the far
// right: Kodare's own version YY.Q.BBBB (T-UI-02, T-UI-03), outside the centred fields.
// Fields that lead somewhere are buttons (T-INV-51, D-196; WA-14, WB-30): Git → the Workspace tab's Git widget,
// Claude → the Agents (else Claude) widget, usage → Settings › Claude usage, "asking in" → that project; their details
// are the button's accessible description as well as its tooltip. Near-limit and outdated usage stand out (WB-31). In
// a narrow window fields are dropped in a set order instead of clipped (WB-32, `statusbarFit.ts`).
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { APP_BUILD, buildDetails, buildText, type AppBuild } from "../appBuild";
import type { AgentsList, ClaudeStatus, GitStatus, RepoStatus, UsageSnapshot } from "../ipc/types";
import { visible } from "../widgets/git/visible";
import { sessionViews, toneCounts } from "../widgets/agents/sessionView";
import { viewOf, type Source, type SourceState } from "../state/sources";
import { waitingStatusText, type WaitingKind } from "../state/claudeWaiting";
import { selectableRow } from "./selection";
import { fitStatusbar, type DropKey } from "./statusbarFit";

/** What the fields open (T-INV-51, D-196). `keyboard`: activated with Enter / Space, so the focus follows (a pointer
 * click gives it back to the terminal, T-UX-01). A field without its action is plain text. */
export interface StatusBarActions {
  /** The Workspace tab with the Git widget expanded. */
  showGit?(keyboard: boolean): void;
  /** The Workspace tab with the Agents widget (else the Claude widget) expanded. */
  showAgents?(keyboard: boolean): void;
  /** Settings › Global › Claude usage. */
  showUsage?(keyboard: boolean): void;
  /** Makes project `projectId` the active one ("Claude: asking in …"). */
  showProject?(projectId: string): void;
}

export interface StatusBarProps {
  /** The active project's Git source; null when no project is open (or there is no source). */
  git: Source<GitStatus> | null;
  /** The shared Claude Code sessions source and the active project (T-M10-06); no field without them. */
  agents?: Source<AgentsList> | null;
  projectId?: string | null;
  /** The active project's Claude terminal's hook status: laid over its session in the count (T-INV-53, WB-11). */
  claudeHook?: ClaudeStatus | null;
  /** Claude usage from the statusline hook's snapshot (T-M13-03); no field without the source. */
  usage?: Source<UsageSnapshot | null> | null;
  /** Background projects whose Claude Code asks or waits for the user, unseen (T-INV-19); asking first. */
  claudeWaiting?: readonly { id?: string; name: string; kind: WaitingKind }[];
  /** What a click on a field opens (T-INV-51). */
  actions?: StatusBarActions;
  /** Kodare's build (T-UI-02); the one fixed at build time unless a test passes its own. */
  build?: AppBuild;
}

/**
 * One field: a button when it has an action (its details as the accessible description and the tooltip), else text
 * with the tooltip. Its text can still be selected; a selecting drag does not activate it (T-INV-13).
 */
function Field({
  fit,
  className,
  title,
  onActivate,
  children,
}: {
  fit: DropKey | "git" | "waiting";
  className?: string;
  title: string;
  onActivate?: (keyboard: boolean) => void;
  children: ReactNode;
}) {
  const descriptionId = useId();
  const cls = `statusbar__field${className ? ` ${className}` : ""}`;
  if (!onActivate)
    return (
      <span className={cls} data-fit={fit} title={title}>
        {children}
      </span>
    );
  return (
    <>
      <button
        type="button"
        className={`${cls} statusbar__button`}
        data-fit={fit}
        title={title}
        aria-describedby={descriptionId}
        {...selectableRow((e) => onActivate(e.detail === 0))}
      >
        {children}
      </button>
      {/* Hidden, but still the description (read on focus, not again in the bar's text). */}
      <span id={descriptionId} hidden>
        {title}
      </span>
    </>
  );
}

/** Busy and waiting sessions of project `projectId` (as reported; other states are not counted). Its Claude
 * terminal's session counts as its hooks say (asking and waiting for you are waiting), as in the Agents widget. */
export function agentCounts(
  list: AgentsList,
  projectId: string,
  hook: ClaudeStatus | null = null,
): { busy: number; waiting: number } {
  if (list.kind !== "sessions") return { busy: 0, waiting: 0 };
  return toneCounts(sessionViews(list.sessions, projectId, hook));
}

const EMPTY_AGENTS: SourceState<AgentsList> = {
  data: null,
  updatedAt: null,
  error: null,
  loading: false,
};

/** "Claude: N busy · M waiting" for the active project, "–" while its sessions are neither; no field while the
 * project has no Claude Code session (J14); "N/A" without the CLI (AC-M10-08). */
function AgentsField({
  source,
  projectId,
  hook,
  onActivate,
}: {
  source: Source<AgentsList>;
  projectId: string;
  hook: ClaudeStatus | null;
  onActivate?: (keyboard: boolean) => void;
}) {
  const state = useSyncExternalStore(source.store.subscribe, source.store.getState);
  // The statusbar is a consumer of the shared source (one CLI call per interval for everything shown).
  useEffect(() => source.show(), [source]);
  const view = viewOf(state ?? EMPTY_AGENTS);
  if (view.kind === "loading") return null;
  if (view.kind === "error" || view.data.kind === "cliMissing")
    return (
      <Field
        fit="agents"
        title={view.kind === "error" ? `Claude Code: ${view.message}` : "Claude Code was not found"}
        onActivate={onActivate}
      >
        Claude: N/A
      </Field>
    );
  // Only while Claude Code runs in the project (J14 (c), D-137): no session, no field.
  const sessions = sessionViews(view.data.sessions, projectId, hook);
  if (sessions.length === 0) return null;
  const { busy, waiting } = toneCounts(sessions);
  const text =
    busy + waiting === 0
      ? "Claude: –"
      : `Claude: ${[busy > 0 ? `${busy} busy` : null, waiting > 0 ? `${waiting} waiting` : null]
          .filter(Boolean)
          .join(" · ")}`;
  return (
    <Field
      fit="agents"
      className={view.stale ? "statusbar__field--stale" : undefined}
      title={`Claude Code sessions in this project${view.stale ? " (could not refresh)" : ""}`}
      onActivate={onActivate}
    >
      {text}
    </Field>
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

/** From this share of a window (%), the usage field is in the warning tone (WB-31, T-INV-51). */
export const USAGE_NEAR = 80;
/** From this share, in the danger tone. */
export const USAGE_FULL = 95;

/** How close the usage is to a limit: the highest window that is not outdated decides. */
export type UsageLevel = "ok" | "near" | "full";

/** What the usage field says (AC-M13-04): "5h N% · 7d M%", its hover text and whether it is stale (captured before
 * a window it reports has reset: its number may be outdated; each window on its own, F-M13-R-10, and marked "(old)"
 * in the text, WB-31). Null: no snapshot (N/A). The limits are the account's, not one session's or project's (H7,
 * T-HOOK-02): the hover says so. `level`: near (≥ 80 %) or at (≥ 95 %) a limit, from the windows that are current. */
export function usageText(
  s: UsageSnapshot | null,
  now: Date,
): { text: string; title: string; stale: boolean; level: UsageLevel } | null {
  if (!s || (!s.fiveHour && !s.sevenDay)) return null;
  const resetMs = (w: UsageSnapshot["fiveHour"]) =>
    w && w.resetsAt !== null ? w.resetsAt * 1000 : null;
  const five = resetMs(s.fiveHour);
  const seven = resetMs(s.sevenDay);
  const passed = (reset: number | null) =>
    reset !== null && now.getTime() > reset && s.capturedAt < reset;
  const staleFive = passed(five);
  const staleSeven = passed(seven);
  const stale = staleFive || staleSeven;
  const windows = [
    { label: "5h", name: "5-hour", w: s.fiveHour, stale: staleFive },
    { label: "7d", name: "7-day", w: s.sevenDay, stale: staleSeven },
  ].filter((x) => x.w !== null);
  const parts = windows.map(
    (x) => `${x.label} ${pct(x.w!.usedPercentage)}${x.stale ? " (old)" : ""}`,
  );
  const current = windows.filter((x) => !x.stale && x.w!.usedPercentage !== null);
  const highest = Math.max(-1, ...current.map((x) => x.w!.usedPercentage!));
  const level: UsageLevel = highest >= USAGE_FULL ? "full" : highest >= USAGE_NEAR ? "near" : "ok";
  const limit = current.find(
    (x) => x.w!.usedPercentage! >= USAGE_NEAR && x.w!.usedPercentage === highest,
  );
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
    limit
      ? `${level === "full" ? "At" : "Near"} the ${limit.name} limit: ${pct(limit.w!.usedPercentage)} used`
      : null,
    five !== null ? `5-hour window resets ${whenText(five, now)}` : null,
    seven !== null ? `7-day window resets ${whenText(seven, now)}` : null,
    staleFive ? "The 5-hour window has reset since: its number is older than it" : null,
    staleSeven ? "The 7-day window has reset since: its number is older than it" : null,
  ]
    .filter(Boolean)
    .join("\n");
  return { text: parts.join(" · "), title, stale, level };
}

function UsageField({
  source,
  now,
  onActivate,
}: {
  source: Source<UsageSnapshot | null>;
  now: Date;
  onActivate?: (keyboard: boolean) => void;
}) {
  const state = useSyncExternalStore(source.store.subscribe, source.store.getState);
  useEffect(() => source.show(), [source]);
  // A null snapshot is an answer ("none yet"), not a missing one: shown as N/A once the first answer came.
  if (state.updatedAt === null && state.error === null) return null;
  const u = usageText(state.data, now);
  if (!u)
    return (
      <Field
        fit="usage"
        title="Claude usage: no data yet. Install the usage hook in Settings (Claude usage); it needs a Claude subscription plan (Pro, Max, Team, …) and an interactive Claude Code session."
        onActivate={onActivate}
      >
        Usage N/A
      </Field>
    );
  return (
    <Field
      fit="usage"
      className={[
        "statusbar__usage",
        u.stale ? "statusbar__field--stale" : null,
        u.level !== "ok" ? `statusbar__usage--${u.level}` : null,
      ]
        .filter(Boolean)
        .join(" ")}
      title={u.title}
      onActivate={onActivate}
    >
      {u.level !== "ok" && <span aria-hidden="true">{"⚠︎ "}</span>}
      {u.text}
    </Field>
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

/** An operation in progress, as the Git field says it (WA-14). */
const OPERATION_TEXT: Record<NonNullable<RepoStatus["operation"]>, string> = {
  merge: "merging",
  rebase: "rebasing",
  am: "applying patches",
  "cherry-pick": "cherry-picking",
  revert: "reverting",
  bisect: "bisecting",
};

/** The Git field's parts (WA-14): ahead / behind its upstream when not zero, and the operation in progress. */
export function gitExtras(g: RepoStatus): { sync: string | null; operation: string | null } {
  const sync =
    g.upstream === null
      ? null
      : [g.ahead ? `↑${g.ahead}` : null, g.behind ? `↓${g.behind}` : null]
          .filter(Boolean)
          .join(" ") || null;
  return { sync, operation: g.operation ? OPERATION_TEXT[g.operation] : null };
}

/** The Git field's details (tooltip and accessible description). */
export function gitDetails(g: RepoStatus, name: string, stale: boolean): string {
  const counts = [
    g.conflicted ? `${g.conflicted} conflicted` : null,
    g.staged ? `${g.staged} staged` : null,
    g.unstaged ? `${g.unstaged} changed` : null,
    g.untracked ? `${g.untracked} untracked` : null,
  ].filter(Boolean);
  const { operation } = gitExtras(g);
  return [
    `${name}: ${counts.length > 0 ? `uncommitted changes (${counts.join(", ")})` : "clean"}${stale ? " (could not refresh)" : ""}`,
    g.upstream !== null
      ? `${g.ahead ?? 0} ahead, ${g.behind ?? 0} behind ${visible(g.upstream)}`
      : null,
    operation ? `A ${g.operation} is in progress` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

function GitField({
  source,
  onActivate,
}: {
  source: Source<GitStatus> | null;
  onActivate?: (keyboard: boolean) => void;
}) {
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
      <Field fit="git" title={`Git: ${view.message}`} onActivate={onActivate}>
        Git N/A
      </Field>
    );
  const g = view.data;
  // Not a repository, or no git: no field (REQ-SB-03).
  if (g.kind !== "repository") return null;
  const dirty = g.staged + g.unstaged + g.untracked + g.conflicted > 0;
  const name = visible(g.branch ?? `detached ${g.head ?? ""}`.trim());
  const { sync, operation } = gitExtras(g);
  return (
    <Field
      fit="git"
      className={`statusbar__git${view.stale ? " statusbar__field--stale" : ""}`}
      title={gitDetails(g, name, view.stale)}
      onActivate={onActivate}
    >
      <span aria-hidden="true">⎇ </span>
      <span className="visually-hidden">Git:</span>{" "}
      {`${name}${sync ? ` ${sync}` : ""}${operation ? ` · ${operation}` : ""}`}
      <span className={dirty ? "statusbar__dirty" : "statusbar__clean"} aria-hidden="true">
        {dirty ? " ●" : " ✓"}
      </span>
      <span className="visually-hidden">{dirty ? ", uncommitted changes" : ", clean"}</span>
    </Field>
  );
}

/** "Claude: asking in a · waiting in b": shown, and announced through a live region that is always there (a region
 * that appears with its text is not announced reliably). As text it is hidden from screen readers so it is not read
 * twice; as a button (it makes the first project the active one) it is a control like the others. */
function WaitingField({
  list,
  onActivate,
}: {
  list: readonly { id?: string; name: string; kind: WaitingKind }[];
  onActivate?: (projectId: string) => void;
}) {
  const text = waitingStatusText(list);
  if (text === null) return null;
  const first = list[0]!;
  const title = list
    .map((w) =>
      w.kind === "asking"
        ? `${w.name}: Claude Code is asking you (a question or a permission)`
        : `${w.name}: Claude Code is waiting for you (it finished)`,
    )
    .join("\n");
  const cls = `statusbar__claude-waiting statusbar__claude-waiting--${first.kind}`;
  if (onActivate && first.id !== undefined) {
    const id = first.id;
    return (
      <Field fit="waiting" className={cls} title={title} onActivate={() => onActivate(id)}>
        {text}
      </Field>
    );
  }
  return (
    <span className={`statusbar__field ${cls}`} data-fit="waiting" aria-hidden="true" title={title}>
      {text}
    </span>
  );
}

export function StatusBar({
  git,
  agents,
  projectId,
  claudeHook = null,
  usage,
  claudeWaiting = [],
  actions = {},
  build = APP_BUILD,
}: StatusBarProps) {
  const now = useMinuteClock();
  const bar = useRef<HTMLElement>(null);
  // Drop what does not fit (WB-32): at each size change of the bar and each change of its fields' text or look (the
  // fields re-render from their own sources, so the bar watches its content rather than its own renders).
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const fit = () => fitStatusbar(el);
    fit();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    resize?.observe(el);
    const content = typeof MutationObserver === "undefined" ? null : new MutationObserver(fit);
    content?.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => {
      resize?.disconnect();
      content?.disconnect();
    };
  }, []);
  return (
    <footer ref={bar} className="statusbar selectable" aria-label="Status bar">
      {/* As wide as the build field, so the fields between them stay centred. */}
      <span className="statusbar__spacer" data-fit="build" data-fit-mirror="" aria-hidden="true" />
      {/* Always there, so a change is announced (T-INV-19). */}
      <span className="visually-hidden" aria-live="polite" aria-atomic="true">
        {waitingStatusText(claudeWaiting) ?? ""}
      </span>
      <GitField source={git} onActivate={actions.showGit} />
      {agents && projectId && (
        <AgentsField
          source={agents}
          projectId={projectId}
          hook={claudeHook}
          onActivate={actions.showAgents}
        />
      )}
      <WaitingField list={claudeWaiting} onActivate={actions.showProject} />
      {usage && <UsageField source={usage} now={now} onActivate={actions.showUsage} />}
      <time
        className="statusbar__field statusbar__clock"
        data-fit="clock"
        dateTime={now.toISOString()}
      >
        {clockText(now)}
      </time>
      <span className="statusbar__build" data-fit="build" title={buildDetails(build)}>
        <span data-fit-content="">{buildText(build)}</span>
      </span>
    </footer>
  );
}
