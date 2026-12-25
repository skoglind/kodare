// The statusbar. Its fields read the sources other views share, so they add no requests. What waits, Git,
// the usage and the computer open a box (`StatusBox.tsx`). In a narrow window fields are dropped in a set order
// (`statusbarFit.ts`).
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { APP_BUILD, buildDetails, buildText, type AppBuild } from "../appBuild";
import { clockText, whenText } from "../text/when";
import { agentInfo, shortName, wordsOf } from "../state/agents";
import type { AgentInfo, GitStatus, RepoStatus, UsageData, UsageSnapshot } from "../ipc/types";
import { visible } from "../text/visible";
import { useNow } from "./common/age";
import { viewOf, type Source, type SourceState } from "../state/sources";
import type { ComputerSource } from "../state/computer";
import { ComputerField } from "./ComputerField";
import { fitStatusbar } from "./statusbarFit";
import { GitBox } from "./GitBox";
import { StatusBox } from "./StatusBox";
import { LimitResets } from "./LimitResets";
import { UsageQuotas } from "./UsageQuotas";
import { WaitingField, type WaitingFieldProps } from "./WaitingField";
import { Button } from "./common/Button";
import { OPERATION_TEXT, uncommittedText } from "../state/gitText";
import { hasReset, USAGE_FULL, USAGE_NEAR } from "../state/usageLevel";

/**
 * `keyboard`: activated with Enter / Space, so the focus follows (a pointer click gives it back to the terminal).
 * A box without its action has no button for it.
 */
export interface StatusBarActions {
  showGit?(keyboard: boolean): void;
  /** Where the usage hook is installed. */
  showUsageSetUp?(keyboard: boolean): void;
  showUsageRules?(keyboard: boolean): void;
  showProject?(projectId: string): void;
}

/** Work the usage rules hold back. */
export interface HeldField {
  /** The projects where the usage is back and the user decides. */
  asks: readonly string[];
  /** Changes when the box does. */
  content: string;
  box: ReactNode;
  /** Its name, for a text about them all. */
  agent: string;
}

interface StatusBarProps {
  git: Source<GitStatus> | null;
  /** Null: the agent of the project that shows tells none. */
  usage?: Source<UsageData> | null;
  /** Whose usage that is. */
  agent?: AgentInfo;
  held?: HeldField;
  computer?: ComputerSource;
  projects?: readonly { id: string; name: string }[];
  waiting?: WaitingFieldProps;
  actions?: StatusBarActions;
  /** The one fixed at build time unless a test passes its own. */
  build?: AppBuild;
}

const NOTHING = { data: null, updatedAt: null, error: null, loading: false };
const EMPTY: SourceState<GitStatus> = NOTHING;
const NO_USAGE: SourceState<UsageData> = NOTHING;
const noSubscribe = () => () => undefined;

const pct = (n: number | null | undefined) =>
  n === null || n === undefined ? "?" : `${Math.round(n)}%`;

/** The highest window that is not outdated decides. */
type UsageLevel = "ok" | "near" | "full";

/**
 * "5 h N% · 7 d M%", with "(old)" at a window that has reset since. Null: no snapshot. The limits are the account's,
 * not one session's or project's: the hover says so.
 */
function usageText(
  s: UsageSnapshot | null,
  now: Date,
  agent = "Claude",
): { text: string; title: string; stale: boolean; level: UsageLevel } | null {
  if (!s || (!s.fiveHour && !s.sevenDay)) return null;
  const resetMs = (w: UsageSnapshot["fiveHour"]) =>
    w && w.resetsAt !== null ? w.resetsAt * 1000 : null;
  const five = resetMs(s.fiveHour);
  const seven = resetMs(s.sevenDay);
  const staleFive = hasReset(s, s.fiveHour, now.getTime());
  const staleSeven = hasReset(s, s.sevenDay, now.getTime());
  const stale = staleFive || staleSeven;
  const windows = [
    { label: "5 h", name: "5-hour", w: s.fiveHour, stale: staleFive },
    { label: "7 d", name: "7-day", w: s.sevenDay, stale: staleSeven },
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
  const title = [
    `Used of your account's ${agent} limits`,
    limit
      ? `${level === "full" ? "At" : "Near"} the ${limit.name} limit: ${pct(limit.w!.usedPercentage)} used`
      : null,
    five !== null ? `5-hour quota resets ${whenText(five, now)}` : null,
    seven !== null ? `7-day quota resets ${whenText(seven, now)}` : null,
    staleFive ? "The 5-hour quota has reset since" : null,
    staleSeven ? "The 7-day quota has reset since" : null,
  ]
    .filter(Boolean)
    .join("\n");
  return { text: parts.join(" · "), title, stale, level };
}

const asksText = (names: readonly string[]) =>
  `Continue in ${names.length === 1 ? names[0] : `${names.length} projects`}?`;

const closing = (close: () => void, lead?: (keyboard: boolean) => void) =>
  lead &&
  ((keyboard: boolean) => {
    close();
    lead(keyboard);
  });

function UsageField({
  source,
  agent,
  held,
  now,
  onSetUp,
  onRules,
}: {
  source: Source<UsageData> | null;
  agent: AgentInfo;
  held?: HeldField;
  now: Date;
  onSetUp?: (keyboard: boolean) => void;
  onRules?: (keyboard: boolean) => void;
}) {
  const state = useSyncExternalStore(
    source?.store.subscribe ?? noSubscribe,
    source ? source.store.getState : () => NO_USAGE,
  );
  useEffect(() => source?.show(), [source]);
  const asks = held && held.asks.length > 0 ? held.asks : null;
  // A null snapshot is an answer ("none yet"), not a missing one: N/A once the first answer came. Without a source only
  // another project's question shows.
  if (source ? state.updatedAt === null && state.error === null : !asks) return null;
  const snapshot = state.data?.snapshot ?? null;
  const name = shortName(agent);
  const u = usageText(snapshot, now, name);
  const toSetUp = wordsOf(agent).ownSettings;
  const title =
    u?.title ??
    `${name} usage: no data yet.${toSetUp ? " Install it in Settings › Global › Agent." : ""}`;
  return (
    <StatusBox
      // Asking, the field stays in a narrow window.
      fit={asks ? "asks" : "usage"}
      className={[
        "statusbar__usage",
        u?.stale ? "statusbar__field--stale" : null,
        u && u.level !== "ok" ? `statusbar__usage--${u.level}` : null,
        asks ? "statusbar__usage--asks" : null,
      ]
        .filter(Boolean)
        .join(" ")}
      title={
        asks
          ? `The usage is back. ${held?.agent} waits for your answer in ${asks.join(", ")}${source ? `\n${title}` : ""}`
          : title
      }
      label={`${name} usage`}
      content={`${held?.content}${JSON.stringify(state.data)}`}
      onOpen={() => source?.trigger()}
      box={(close) =>
        source ? (
          <UsageBox
            snapshot={snapshot}
            resets={state.data?.resets ?? null}
            held={held?.box}
            onSetUp={toSetUp && closing(close, onSetUp)}
            onRules={closing(close, onRules)}
          />
        ) : (
          held?.box
        )
      }
    >
      {asks && (
        <>
          <span className="statusbar__asks">{asksText(asks)}</span>
          {source && " · "}
        </>
      )}
      {u && u.level !== "ok" && <span aria-hidden="true">{"⚠︎ "}</span>}
      {source && (u?.text ?? "Usage N/A")}
    </StatusBox>
  );
}

function UsageBox({
  snapshot,
  resets,
  held,
  onSetUp,
  onRules,
}: {
  snapshot: UsageSnapshot | null;
  resets: UsageData["resets"];
  held?: ReactNode;
  onSetUp?: (keyboard: boolean) => void;
  onRules?: (keyboard: boolean) => void;
}) {
  const now = useNow(true);
  const known = snapshot !== null && (snapshot.fiveHour !== null || snapshot.sevenDay !== null);
  const onLead = known ? onRules : onSetUp;
  return (
    <>
      {held}
      <UsageQuotas snapshot={snapshot} now={now} />
      {!known && <p className="status-box__note">No figures yet</p>}
      <LimitResets resets={resets} now={now} />
      {onLead && (
        <div className="status-box__actions">
          <Button onClick={(e) => onLead(e.detail === 0)}>
            {known ? "Usage rules" : "Set up…"}
          </Button>
        </div>
      )}
    </>
  );
}

/** One timer aligned to the minute. */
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

function gitExtras(g: RepoStatus): { sync: string | null; operation: string | null } {
  const sync =
    g.upstream === null
      ? null
      : [g.ahead ? `↑${g.ahead}` : null, g.behind ? `↓${g.behind}` : null]
          .filter(Boolean)
          .join(" ") || null;
  return { sync, operation: g.operation ? OPERATION_TEXT[g.operation] : null };
}

function gitDetails(g: RepoStatus, name: string, stale: boolean): string {
  const uncommitted = uncommittedText(g);
  const { operation } = gitExtras(g);
  return [
    `${name}${uncommitted ? `: uncommitted changes (${uncommitted})` : ""}${stale ? " (could not refresh)" : ""}`,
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
  onShow,
}: {
  source: Source<GitStatus> | null;
  onShow?: (keyboard: boolean) => void;
}) {
  const state = useSyncExternalStore(
    source?.store.subscribe ?? noSubscribe,
    source ? source.store.getState : () => EMPTY,
  );
  // The source runs only while something shows it.
  useEffect(() => source?.show(), [source]);
  if (!source) return null;
  const view = viewOf(state);
  if (view.kind === "loading") return null;
  if (view.kind === "error")
    return (
      <StatusBox
        fit="git"
        title={`Git: ${view.message}`}
        label="Git"
        onOpen={() => source.trigger()}
        box={() => <p className="status-box__note">{visible(view.message)}</p>}
      >
        Git N/A
      </StatusBox>
    );
  const g = view.data;
  if (g.kind !== "repository") return null;
  const dirty = g.staged + g.unstaged + g.untracked + g.conflicted > 0;
  const name = visible(g.branch ?? `detached ${g.head ?? ""}`.trim());
  const { sync, operation } = gitExtras(g);
  return (
    <StatusBox
      fit="git"
      className={`statusbar__git${view.stale ? " statusbar__field--stale" : ""}`}
      title={gitDetails(g, name, view.stale)}
      label="Git"
      content={g}
      onOpen={() => source.trigger()}
      box={(close) => (
        <GitBox
          repo={g}
          stale={view.stale}
          onShow={
            onShow &&
            ((keyboard) => {
              close();
              onShow(keyboard);
            })
          }
        />
      )}
    >
      <span aria-hidden="true">⎇ </span>
      <span className="visually-hidden">Git:</span>{" "}
      {`${name}${sync ? ` ${sync}` : ""}${operation ? ` · ${operation}` : ""}`}
      {dirty && (
        <>
          <span className="statusbar__dirty" aria-hidden="true">
            {" ●"}
          </span>
          <span className="visually-hidden">with uncommitted changes</span>
        </>
      )}
    </StatusBox>
  );
}

export function StatusBar({
  git,
  usage,
  agent = agentInfo("claude"),
  held,
  computer,
  projects = [],
  waiting,
  actions = {},
  build = APP_BUILD,
}: StatusBarProps) {
  const now = useMinuteClock();
  const bar = useRef<HTMLElement>(null);
  // The fields re-render from their own sources, so the bar watches its content rather than its own renders.
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const fit = () => fitStatusbar(el);
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(el);
    const content = typeof MutationObserver === "undefined" ? null : new MutationObserver(fit);
    content?.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => {
      resize.disconnect();
      content?.disconnect();
    };
  }, []);
  return (
    <footer ref={bar} className="statusbar selectable" aria-label="Status bar">
      {/* As wide as the version, so the fields between them stay centred. */}
      <span className="statusbar__spacer" data-fit="build" data-fit-mirror="" aria-hidden="true" />
      <GitField source={git} onShow={actions.showGit} />
      {waiting && <WaitingField {...waiting} />}
      {usage !== undefined && (
        <UsageField
          source={usage}
          agent={agent}
          held={held}
          now={now}
          onSetUp={actions.showUsageSetUp}
          onRules={actions.showUsageRules}
        />
      )}
      {computer && (
        <ComputerField source={computer} projects={projects} showProject={actions.showProject} />
      )}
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
