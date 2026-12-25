// The agent's widget: the state from Kodare's hooks, the context from the statusline hook's snapshot. Choosing a model
// or an effort, and Compact, type the slash command into the Claude terminal under the rules of claudeInput.ts; a
// refusal leaves the dropdown on what Claude Code runs and says why.
import { useNow } from "../../ui/common/age";
import { Button } from "../../ui/common/Button";
import { errorText } from "../../ipc/errors";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import type { IdlePauseStore, UntoldView } from "./following";
import { KeepGoingHere, type KeepGoingDeps } from "./KeepGoingHere";
import type { AgentId, AgentInfo, ClaudeStatus, UsageData, UsageSnapshot } from "../../ipc/types";
import { agentInfo, agentOf, shortName, useAgent, wordsOf } from "../../state/agents";
import type { Source } from "../../state/sources";
import { NOT_TYPED } from "../../terminal/claudeInput";
import { shownBaseName } from "../../state/wirePath";
import { visible } from "../../text/visible";
import { whenText } from "../../text/when";
import { Dropdown } from "../../ui/common/Dropdown";
import { Info } from "../../ui/common/Info";
import {
  defineWidget,
  WIDGET_INFO,
  type SettingsLink,
  type WidgetBodyProps,
  type WidgetDefinition,
} from "../../widgets/registry";
import { SettingsButton } from "../../widgets/SettingsButton";
import { News, type NewsServices } from "./News";
import { NO_HOOK_EVENT_MS, TESTED_CLAUDE_CODE } from "./claudeCompat";

const USAGE_SETTINGS: SettingsLink = {
  label: "Set up usage…",
  tab: "global",
  section: "settings-usage",
};

export interface ClaudeWidgetDeps {
  /** Shared with the statusbar. */
  usageOf(agent: AgentId): Source<UsageData> | null;
  /** Rejects with the reason; aborting `signal` stops it before anything is typed. */
  send(projectId: string, line: string, signal?: AbortSignal): Promise<void>;
  /** Something below may say another thing of a project now. */
  subscribe(listener: () => void): () => void;
  /** Null when Claude Code does not run there or has no hooks. */
  hookStatus?(projectId: string): ClaudeStatus | null;
  focusTerminal?(projectId: string): void;
  /** Shown while the user has it on. */
  news?: NewsServices;
  /** With hooks or without. */
  running?(projectId: string): boolean;
  /** The usage hook is a Kodare that is no longer there (moved, an older install). */
  usageHookMoved?(): boolean;
  /** The version of the `claude` Kodare starts; null when unknown. */
  claudeVersion?(): Promise<string | null>;
  idlePause: IdlePauseStore;
  keepGoing?: KeepGoingDeps;
  /** The answers, the tasks sent back and the pictures judged that Claude Code was not told about yet, and leaving them untold. */
  untold?: UntoldView;
  /** What is said of work that the usage rules hold and that goes on by itself; null: nothing is held so. */
  stopped?(projectId: string): string | null;
}

export const USAGE_HOOK_MOVED =
  "Claude Code reports its usage to a Kodare that is gone. Repair it in Settings › Global › Agent › Claude usage.";

/**
 * The hooks may not work with this version, or managed settings block them. Not for a `claude` started by hand
 * (`unhooked`).
 */
function hooksSilent(c: ClaudeStatus | null, now: number): boolean {
  return (
    !!c &&
    !c.unhooked &&
    c.event === null &&
    typeof c.startedAt === "number" &&
    now - c.startedAt >= NO_HOOK_EVENT_MS
  );
}

/** What is behind the (i) while the hooks are silent; `version`: the running Claude Code's, null when not known. */
function silentHooksNote(version: string | null): string {
  const blocked = "block Kodare's hooks (allowManagedHooksOnly)";
  const why =
    version === TESTED_CLAUDE_CODE
      ? `your organization's settings may ${blocked}`
      : `${version === null ? "this Claude Code" : `Claude Code ${version}`} may not work with Kodare (tested: ${TESTED_CLAUDE_CODE}), or your organization's settings ${blocked}`;
  return `Look in its terminal: it may ask you to log in or to trust the folder. If not, ${why}.`;
}

const UNHOOKED_NOTE =
  "Kodare did not start it, so it cannot see what it does. End it, then choose Restart shell in the terminal's menu.";

/**
 * What Claude Code does, and what is behind the (i). `c`: its state from the hooks; without it, `runs`: whether it
 * runs at all. `stopped`: see `ClaudeWidgetDeps`.
 */
function stateText(
  c: ClaudeStatus | null,
  runs: boolean,
  now: number = Date.now(),
  version: string | null = null,
  stopped: string | null = null,
): { label: string; info?: string } {
  if (!c) return { label: runs ? "Running" : "Not running" };
  switch (c.state) {
    case "idle":
      if (stopped !== null) return { label: stopped };
      return { label: c.detail === "background" ? "Waiting, tasks running" : "Waiting for you" };
    case "busy":
      return { label: "Busy" };
    case "asking":
      return { label: "Asking you" };
    case "ended":
      return { label: "Ended" };
    case "unknown":
      // One that says itself what it does can have been started without Kodare too.
      if (c.event === "Interrupt") return { label: "Interrupted" };
      if (c.unhooked) return { label: "Started without Kodare", info: UNHOOKED_NOTE };
      if (hooksSilent(c, now))
        return { label: "Unknown: check the terminal", info: silentHooksNote(version) };
      return { label: "Unknown" };
  }
}

function stateTone(
  c: ClaudeStatus,
  stopped: string | null,
): {
  tone: "asking" | "waiting" | "busy" | "other";
  icon: string;
} {
  switch (c.state) {
    case "asking":
      return { tone: "asking", icon: "?" };
    case "idle":
      if (stopped !== null) return { tone: "other", icon: "–" };
      return { tone: "waiting", icon: "✓" };
    case "busy":
      return { tone: "busy", icon: "⋯" };
    default:
      return { tone: "other", icon: "–" };
  }
}

/**
 * The model, effort and context of this project's session. The shared snapshot counts only when it is from the
 * same session, or, with no session known from hooks, as the latest of any session: another session's numbers are
 * never shown as this one's.
 */
export function sessionFacts(
  shared: UsageSnapshot | null,
  hook: ClaudeStatus | null,
): { facts: UsageSnapshot | null; from: "session" | "latest" | "other" | "none" } {
  const session = hook?.sessionId ?? null;
  if (hook?.usage && (session === null || hook.usage.sessionId === session))
    return { facts: hook.usage, from: "session" };
  if (session === null) return { facts: shared, from: shared ? "latest" : "none" };
  if (shared && shared.sessionId === session) return { facts: shared, from: "session" };
  if (!shared) return { facts: null, from: "none" };
  return { facts: null, from: "other" };
}

/** Claude Code's aliases for the latest model of each kind; it lists them nowhere a program can read. */
export const MODELS: readonly string[] = ["default", "opus", "sonnet", "haiku", "fable"];
/** `/effort`'s; Claude Code says so in its terminal when a model does not take one. */
export const EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max", "auto"];

/**
 * Whether `option` is what Claude Code runs: a model by its display name's first word ("Opus 5.5" is `opus`) or
 * its full name.
 */
function isRunning(kind: "model" | "effort", option: string, running: string | null): boolean {
  if (running === null) return false;
  const r = running.trim().toLowerCase();
  const o = option.toLowerCase();
  if (r === o) return true;
  return kind === "model" && o !== "default" && r.split(/\s+/)[0] === o;
}

/** The dropdowns' value for "what Claude Code runs now": choosing it sends nothing. */
const RUNNING = "";
/** How long a choice is shown as "switching" while the statusline has not reported it. */
const SWITCH_SHOWN_MS = 30_000;
const NOW_STEP_MS = 10_000;
/** A refusal stays until the next action. */
const NOTE_SHOWN_MS = 5_000;
const CONTEXT_WARN_PERCENT = 80;

type Kind = "model" | "effort";
interface Switch {
  kind: Kind;
  to: string;
  /** The running value when the command was typed: a different one ends the "switching". */
  from: string | null;
  at: number;
  /** False: still waiting to be typed. */
  typed: boolean;
}

const untoldIn = (deps: ClaudeWidgetDeps, projectId: string): string =>
  (deps.untold?.waiting(projectId) ?? []).map((a) => shownBaseName(a.id)).join(", ");

const showsAnyOf = ({ abilities }: AgentInfo): boolean =>
  abilities.state || abilities.told || abilities.model || abilities.compacts;

export function claudeWidget(deps: ClaudeWidgetDeps): WidgetDefinition {
  function ClaudeBody({ projectId, data: view, openView }: WidgetBodyProps<UsageData>) {
    const agent = useAgent(projectId);
    const { name, abilities } = agent;
    // Of one that Kodare could tell things, and cannot now.
    const deaf = agentInfo(agent.id).abilities.told && !abilities.told;
    const savedAt = useStore(deps.idlePause, (s) => s.saved[projectId]);
    const hook = useSyncExternalStore(deps.subscribe, () => deps.hookStatus?.(projectId) ?? null);
    const present = useSyncExternalStore(deps.subscribe, () => deps.running?.(projectId) ?? true);
    const untold = useSyncExternalStore(deps.subscribe, () => untoldIn(deps, projectId));
    const stopped = useSyncExternalStore(deps.subscribe, () => deps.stopped?.(projectId) ?? null);
    const { facts: data, from } = sessionFacts(view.snapshot, hook);
    const [busy, setBusy] = useState(false);
    const [switching, setSwitching] = useState<Switch | null>(null);
    const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
    const now = useNow(true, NOW_STEP_MS);
    const root = useRef<HTMLDivElement>(null);
    const cancelButton = useRef<HTMLButtonElement>(null);
    const abort = useRef<AbortController | null>(null);
    /** The control a send started from while it had the focus. */
    const origin = useRef<HTMLElement | null>(null);
    useEffect(() => {
      if (!note?.ok) return;
      const timer = setTimeout(() => setNote(null), NOTE_SHOWN_MS);
      return () => clearTimeout(timer);
    }, [note]);
    // While a send waits the focus is on Cancel, and back when it settles, unless it went somewhere else meanwhile.
    useEffect(() => {
      const start = origin.current;
      if (!start) return;
      if (busy) {
        cancelButton.current?.focus();
        return;
      }
      origin.current = null;
      const at = document.activeElement;
      if (start.isConnected && (at === null || at === document.body)) start.focus();
    }, [busy]);
    // Asked once per start.
    const silentSince = hooksSilent(hook, now) ? (hook?.startedAt ?? null) : null;
    const [version, setVersion] = useState<{ since: number; version: string | null } | null>(null);
    useEffect(() => {
      if (silentSince === null || !deps.claudeVersion) return;
      let live = true;
      const settle = (v: string | null) => {
        if (live) setVersion({ since: silentSince, version: v });
      };
      deps.claudeVersion().then(settle, () => settle(null));
      return () => {
        live = false;
      };
    }, [silentSince]);
    const runs = hook !== null || present;
    const state = stateText(
      hook,
      runs,
      now,
      version?.since === silentSince ? version.version : null,
      stopped,
    );
    const running: Record<Kind, string | null> = {
      model: data?.model ?? null,
      effort: data?.effort ?? null,
    };
    const pendingOf = (kind: Kind): string | null =>
      switching &&
      switching.kind === kind &&
      (!switching.typed ||
        (running[kind] === switching.from && Math.abs(now - switching.at) < SWITCH_SHOWN_MS))
        ? switching.to
        : null;
    const send = (line: string, change?: { kind: Kind; to: string }) => {
      const at = document.activeElement;
      origin.current = at instanceof HTMLElement && root.current?.contains(at) ? at : null;
      const control = new AbortController();
      abort.current = control;
      setNote(null);
      setBusy(true);
      if (change)
        setSwitching({ ...change, from: running[change.kind], at: Date.now(), typed: false });
      deps.send(projectId, line, control.signal).then(
        () => {
          abort.current = null;
          setBusy(false);
          if (change)
            setSwitching((s) =>
              s && s.kind === change.kind ? { ...s, typed: true, at: Date.now() } : s,
            );
          setNote({ ok: true, text: `Sent ${line}` });
        },
        (e: unknown) => {
          abort.current = null;
          setBusy(false);
          setSwitching(null);
          const text = errorText(e);
          // The user's own Cancel is no failure.
          const cancelled = control.signal.aborted && text === NOT_TYPED.cancelled;
          setNote({ ok: cancelled, text });
        },
      );
    };
    const choice = (kind: Kind, options: readonly string[], label: string) => {
      const current = running[kind];
      const pending = pendingOf(kind);
      const shown = current !== null ? visible(current) : "—";
      return (
        <Dropdown
          label={label}
          className="claude__choice"
          value={RUNNING}
          busy={busy}
          options={[
            { value: RUNNING, label: pending !== null ? `${shown} → ${pending}…` : shown },
            {
              group: "Switch to",
              options: options.map((o) => ({
                value: o,
                label: isRunning(kind, o, current) ? `${o} (running)` : o,
              })),
            },
          ]}
          onChange={(to) => send(`/${kind} ${to}`, { kind, to })}
        />
      );
    };
    const tone = hook ? stateTone(hook, stopped) : { tone: "other" as const, icon: "–" };
    const hookMoved = deps.usageHookMoved?.() ?? false;
    const used =
      data?.contextUsed !== null && data?.contextUsed !== undefined
        ? Math.min(100, Math.max(0, Math.round(data.contextUsed)))
        : null;
    return (
      <div className="claude" ref={root}>
        {abilities.state && (
          <div className="claude__head">
            <Button
              kind="quiet"
              className={`claude__state claude__state--${tone.tone}`}
              aria-label={`${name}: ${state.label}`}
              title="Go to the terminal"
              onClick={() => deps.focusTerminal?.(projectId)}
            >
              <span className="claude__state-icon" aria-hidden="true">
                {tone.icon}
              </span>
              {state.label}
            </Button>
            {state.info && (
              <Info label="About the state" text={(deaf && wordsOf(agent).deaf) || state.info} />
            )}
          </div>
        )}
        {deaf && !state.info && (
          <p className="widget__note">
            Kodare cannot tell it anything
            <Info label="Why" text={wordsOf(agent).deaf ?? UNHOOKED_NOTE} />
          </p>
        )}
        {savedAt !== undefined && (
          <p className="widget__note" role="status">
            Saved {whenText(savedAt, new Date(now))}, safe to close
          </p>
        )}
        {runs && (abilities.model || abilities.compacts) && (
          <dl className="claude__facts facts">
            {abilities.model && (
              <>
                <dt>
                  Model
                  {from === "latest" && data?.model && (
                    <Info
                      label="About model, effort and context"
                      text={`From the latest ${name} session, maybe another project's.`}
                    />
                  )}
                </dt>
                <dd>{choice("model", MODELS, "Model")}</dd>
                <dt>Effort</dt>
                <dd>{choice("effort", EFFORTS, "Effort")}</dd>
              </>
            )}
            <dt>Context</dt>
            <dd className="claude__context">
              {used !== null ? (
                <>
                  <span
                    role="meter"
                    aria-label="Context used"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={used}
                    aria-valuetext={`${used}% used`}
                    className={`claude__meter${used >= CONTEXT_WARN_PERCENT ? " claude__meter--high" : ""}`}
                  >
                    <span className="claude__meter-fill" style={{ width: `${used}%` }} />
                  </span>
                  <span className="claude__context-text">{used}%</span>
                </>
              ) : (
                <span className="claude__context-text">
                  <span aria-hidden="true">—</span>
                  <span className="visually-hidden">unknown</span>
                </span>
              )}
              {abilities.compacts && (
                <Button className="claude__compact" busy={busy} onClick={() => send("/compact")}>
                  Compact
                </Button>
              )}
            </dd>
          </dl>
        )}
        {wordsOf(agent).ownSettings && from !== "other" && !data?.model && (
          <div className="widget__actions">
            {hookMoved && <span className="widget__note">Claude usage is not read</span>}
            <SettingsButton
              projectId={projectId}
              openView={openView}
              link={hookMoved ? { ...USAGE_SETTINGS, label: "Repair…" } : USAGE_SETTINGS}
            />
          </div>
        )}
        {abilities.told && deps.keepGoing && (
          <KeepGoingHere projectId={projectId} deps={deps.keepGoing} />
        )}
        {abilities.told && untold !== "" && (
          <div className="claude__row claude__waiting">
            <span className="widget__note">Not told yet: {untold}</span>
            <Button
              kind="quiet"
              className="button--compact"
              onClick={() => deps.untold?.cancel(projectId)}
            >
              Do not tell
            </Button>
          </div>
        )}
        {busy && (
          <div className="claude__row claude__waiting">
            <span role="status" className="widget__note">
              Waiting…
            </span>
            <Button ref={cancelButton} onClick={() => abort.current?.abort()}>
              Cancel
            </Button>
          </div>
        )}
        {note && (
          <p
            className={`widget__note${note.ok ? "" : " widget__note--error"}`}
            role={note.ok ? "status" : "alert"}
          >
            {note.text}
          </p>
        )}
        {deps.news && <News projectId={projectId} services={deps.news} />}
      </div>
    );
  }

  const definition: WidgetDefinition<UsageData> = {
    id: "claude",
    title: WIDGET_INFO.claude.title,
    source: (projectId) => deps.usageOf(agentOf(projectId).id),
    emptyText: "",
    Body: ClaudeBody,
    of: (agent) => (showsAnyOf(agent) ? { ...definition, title: shortName(agent) } : null),
  };
  return defineWidget<UsageData>(definition);
}
