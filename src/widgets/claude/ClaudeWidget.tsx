// The Claude widget (source 14, F14-18; F14-08; T-CHG-19): Claude Code in this project's Claude terminal, at a glance
// and at a click. It shows the state from Kodare's hooks and the context use from the statusline hook's snapshot
// (when installed). The model and effort are two dropdowns that show what Claude Code runs; choosing another value
// types `/model <alias>` or `/effort <level>` into the Claude terminal at once, and "Compact" types `/compact` — the
// same as typing them there, under the safe-send rules (claudeWorklog.ts: only while Claude Code is idle at its
// prompt with no unsent text of the user's, never over one of its questions). A refusal leaves the dropdown on the
// running value and says why (D-185).
// With Kodare's hooks (T-HOOK-02) it also shows what Claude Code is doing (waiting for you, busy, asking), and the
// model, effort and context are this project's session's own (H7): its terminal's snapshot, or the shared snapshot
// only when that one is from the same session — another session's numbers are not shown as this project's.
// The state is a pill as the widget's first line (WB-08, T-INV-19): icon, words and colour — amber for asking, blue for
// waiting, muted for busy — in the same words as the project tab's marker and the statusbar; a click on it focuses the
// Claude terminal.
// TASK-000003: the state row is always there — without hook data it says whether Claude Code runs in the project's
// Claude terminal at all (WB-03), and the controls say why they are off when it does not; with no statusline snapshot
// at all the install hint shows, not "another session's snapshot" (WB-02); the facts say how old they are (WB-06).
// T-INV-79 (TASK-000019): the dropdowns' choices come from `claude.models` / `claude.efforts` (WB-07, D-288: Claude
// Code 2.1.332 lists them nowhere a program can read without a session), under "Switch to" with the running one marked;
// the context is a slim meter with Compact beside it (WB-09); a send waiting for Claude Code to be idle says so and can
// be cancelled, and a success note goes after a few seconds (WB-10, D-289).
// T-INV-31b (TASK-000054): when Claude Code has sent no hook event in NO_HOOK_EVENT_MS since its process started, a
// note says its hooks may not work with this version (`claude --version`) and names the version Kodare was tested
// with (claudeCompat.ts).
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { ClaudeStatus, UsageSnapshot } from "../../ipc/types";
import type { GlobalSettingsStore } from "../../state/settingsStore";
import type { Source } from "../../state/sources";
import { NOT_TYPED } from "../../terminal/claudeWorklog";
import { visible } from "../git/visible";
import {
  defineWidget,
  type SettingsLink,
  type WidgetBodyProps,
  type WidgetDefinition,
} from "../registry";
import { SettingsButton } from "../SettingsButton";
import { NO_HOOK_EVENT_MS, TESTED_CLAUDE_CODE } from "./claudeCompat";

/** Settings › Global › Claude usage, where the statusline hook is installed (T-INV-38, WB-34). */
const USAGE_SETTINGS: SettingsLink = {
  label: "Open Settings",
  tab: "global",
  section: "settings-usage",
};

export interface ClaudeWidgetDeps {
  /** The usage snapshot (model, effort, context), shared with the statusbar. */
  snapshot: Source<{ snapshot: UsageSnapshot | null }>;
  /**
   * Types a slash command into the project's Claude terminal under the safe-send rules; rejects with the reason.
   * `signal` aborted (Cancel while it waits for Claude Code to be idle, WB-10) stops it before anything is typed.
   */
  send(projectId: string, line: string, signal?: AbortSignal): Promise<void>;
  /** The global settings: `claude.models` / `claude.efforts` (WB-07); without them, MODELS and EFFORTS. */
  settings?: GlobalSettingsStore;
  /** The hook status of the project's Claude Code; null when it does not run there or has no hooks. */
  hookStatus?(projectId: string): ClaudeStatus | null;
  /** Focuses the project's Claude terminal (the state pill's click, WB-08). */
  focusTerminal?(projectId: string): void;
  /** Whether Claude Code runs in the project's Claude terminal (its foreground program), hooks or not (WB-03). */
  running?(projectId: string): boolean;
  /** Claude Code's usage hook is a Kodare that is no longer there (moved / older install; WB-05). */
  usageHookMoved?(): boolean;
  /** The version of the `claude` Kodare starts (`claude --version`); null when unknown (T-INV-31b). */
  claudeVersion?(): Promise<string | null>;
}

/** The start's warning and the widget's note when the usage hook names a Kodare that is no longer there (WB-05). */
export const USAGE_HOOK_MOVED =
  "Claude Code's usage hook points to a Kodare that is no longer there (moved, renamed or an older install): model, effort and context stay empty. Settings › Claude usage › Install repairs it.";

/** Facts older than this are dimmed and say so (WB-06). */
export const STALE_FACTS_MS = 5 * 60_000;

/** "just now", "3 min ago", "2 h ago" for a snapshot taken at `at` (WB-06). */
export function ageText(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/** The state row without hook data (WB-03): whether Claude Code runs in the terminal at all. */
export function presenceLabel(running: boolean): string {
  return running
    ? "running, no state (started without Kodare's hooks)"
    : "not running in this project's Claude terminal";
}

/**
 * Whether Claude Code has sent no hook event in the NO_HOOK_EVENT_MS since it started (T-INV-31b): its hooks may not
 * work with this version, or managed settings block them. Not for a `claude` started by hand (`unhooked`).
 */
export function hooksSilent(c: ClaudeStatus | null, now: number): boolean {
  return (
    !!c &&
    !c.unhooked &&
    c.event === null &&
    typeof c.startedAt === "number" &&
    now - c.startedAt >= NO_HOOK_EVENT_MS
  );
}

/**
 * The widget's note while the hooks are silent (T-INV-31b, D-299): the running Claude Code's version (`claude
 * --version`; null: unknown; undefined: not asked yet), the version Kodare was tested with, and the other reasons for
 * no event.
 */
export function silentHooksNote(version: string | null | undefined): string {
  const seconds = Math.round(NO_HOOK_EVENT_MS / 1000);
  const which =
    version === undefined
      ? "Claude Code"
      : version !== null
        ? `Claude Code ${version}`
        : "Claude Code (version unknown)";
  const why =
    version === TESTED_CLAUDE_CODE
      ? `Kodare was tested with this version, so managed settings may allow only managed hooks (allowManagedHooksOnly).`
      : `Its hooks may not work with this version (Kodare was tested with Claude Code ${TESTED_CLAUDE_CODE}), or managed settings allow only managed hooks (allowManagedHooksOnly).`;
  return `${which} has sent Kodare no hook event in the ${seconds} s since it started. ${why} A login or folder-trust question also comes before the first event; a claude started by hand has no Kodare hooks.`;
}

/** What the widget says about Claude Code's state from its hooks; null without hook data. */
export function stateLabel(c: ClaudeStatus | null, now: number = Date.now()): string | null {
  if (!c) return null;
  switch (c.state) {
    case "idle":
      return c.detail === "background"
        ? "waiting for you (background tasks still running)"
        : "waiting for you";
    case "busy":
      return "busy";
    case "asking":
      return "asking you (answer in the terminal)";
    case "ended":
      return "ended";
    case "unknown":
      // DEC-000013 `hand_claude`: a `claude` started by hand is not wrapped; its state is unknown, with a hint.
      if (c.unhooked)
        return "unknown (a claude started by hand has no Kodare hooks; Restart shell in its terminal starts one with them)";
      if (hooksSilent(c, now)) return "unknown (no hook event from Claude Code since it started)";
      return c.event === null
        ? "unknown (no event from Claude Code yet)"
        : "unknown (after Esc or Ctrl+C, until Claude Code's next event)";
  }
}

/** The state pill's tone and icon (WB-08): amber for asking, blue for waiting, muted for the rest. */
export function stateTone(c: ClaudeStatus): {
  tone: "asking" | "waiting" | "busy" | "other";
  icon: string;
} {
  switch (c.state) {
    case "asking":
      return { tone: "asking", icon: "?" };
    case "idle":
      return { tone: "waiting", icon: "✓" };
    case "busy":
      return { tone: "busy", icon: "⋯" };
    default:
      return { tone: "other", icon: "–" };
  }
}

/**
 * The model, effort and context to show for the project's Claude session (H7): the terminal's own snapshot when it
 * is from the hooks' session; the shared snapshot only when its session is that one (`session`); with no session
 * known from hooks, the shared snapshot as the latest of any session (`latest`); else nothing (`other`: the shared
 * snapshot is another session's).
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
  // No snapshot at all (the usage hook is not installed: a fresh install) is not another session's (WB-02).
  if (!shared) return { facts: null, from: "none" };
  return { facts: null, from: "other" };
}

/**
 * Models offered without `claude.models` (the backend's defaults, `DEFAULT_CLAUDE_MODELS`): Claude Code's aliases for
 * the latest model of each kind (`claude --help`, `/model`).
 */
export const MODELS: readonly string[] = ["default", "opus", "sonnet", "haiku", "fable"];
/**
 * Effort levels offered without `claude.efforts`: `/effort`'s (Claude Code says so in its terminal when a model does
 * not take one).
 */
export const EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max", "auto"];

/**
 * Whether `option` is what Claude Code runs (`running`, from its statusline): an effort by its name, a model by its
 * display name's first word ("Opus 5.5" is `opus`) or its full name (WB-07). `default` names no model of its own.
 */
export function isRunning(
  kind: "model" | "effort",
  option: string,
  running: string | null,
): boolean {
  if (running === null) return false;
  const r = running.trim().toLowerCase();
  const o = option.toLowerCase();
  if (r === o) return true;
  return kind === "model" && o !== "default" && r.split(/\s+/)[0] === o;
}

/** The dropdowns' own value for "what Claude Code runs now": choosing it again sends nothing. */
const RUNNING = "";
/** How long a sent choice is shown as "switching" while the statusline has not reported it yet. */
export const SWITCH_SHOWN_MS = 30_000;
/** How long a success note stays (WB-10); a refusal stays until the next action. */
export const NOTE_SHOWN_MS = 5_000;
/** The context meter's warning tone from this share used (WB-09). */
export const CONTEXT_WARN_PERCENT = 80;

const NO_SETTINGS: GlobalSettingsStore = createStore(() => ({
  settings: null,
  version: null,
  widgetsDraft: null,
}));

type Kind = "model" | "effort";
interface Switch {
  kind: Kind;
  to: string;
  /** The running value when the command was typed: a different one ends the "switching". */
  from: string | null;
  at: number;
  /** Typed (true) or still waiting for the safe-send rules (false). */
  typed: boolean;
}

export function claudeWidget(deps: ClaudeWidgetDeps): WidgetDefinition {
  function ClaudeBody({
    projectId,
    data: view,
    openView,
  }: WidgetBodyProps<{ snapshot: UsageSnapshot | null }>) {
    const [hook, setHook] = useState<ClaudeStatus | null>(
      () => deps.hookStatus?.(projectId) ?? null,
    );
    const presentNow = () => deps.running?.(projectId) ?? true;
    const [present, setPresent] = useState<boolean>(presentNow);
    const { facts: data, from } = sessionFacts(view.snapshot, hook);
    const models = useStore(deps.settings ?? NO_SETTINGS, (s) => s.settings?.claude.models);
    const efforts = useStore(deps.settings ?? NO_SETTINGS, (s) => s.settings?.claude.efforts);
    const [busy, setBusy] = useState(false);
    const [switching, setSwitching] = useState<Switch | null>(null);
    const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const root = useRef<HTMLDivElement>(null);
    const cancelButton = useRef<HTMLButtonElement>(null);
    /** The pending send's Cancel (WB-10). */
    const abort = useRef<AbortController | null>(null);
    /** The control a send started from while it had the focus: the focus goes to Cancel and back (D-270). */
    const origin = useRef<HTMLElement | null>(null);
    // The state from the poller's hook status: looked at again every 2 s while shown.
    useEffect(() => {
      const timer = setInterval(() => {
        setHook(deps.hookStatus?.(projectId) ?? null);
        setPresent(deps.running?.(projectId) ?? true);
        setNow(Date.now());
      }, 2000);
      return () => clearInterval(timer);
    }, [projectId]);
    // A success note goes after a few seconds; a refusal stays until the next action (WB-10).
    useEffect(() => {
      if (!note?.ok) return;
      const timer = setTimeout(() => setNote(null), NOTE_SHOWN_MS);
      return () => clearTimeout(timer);
    }, [note]);
    // The controls are disabled while a send waits: the focus they had goes to Cancel, and back when it settles —
    // unless it went somewhere else meanwhile.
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
    // No hook event since Claude Code started a while ago (T-INV-31b): its version, asked once per start.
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
    // Hook data means it runs; without it, the terminal's foreground program says (WB-03).
    const runs = hook !== null || present;
    const state = stateLabel(hook, now) ?? presenceLabel(runs);
    /** Why the controls are off; null while they work. */
    const off = runs ? null : "Claude Code is not running in this project's Claude terminal.";
    const running: Record<Kind, string | null> = {
      model: data?.model ?? null,
      effort: data?.effort ?? null,
    };
    /** The choice being switched to, while Claude Code has not reported it (or not yet been typed). */
    const pendingOf = (kind: Kind): string | null =>
      switching &&
      switching.kind === kind &&
      (!switching.typed ||
        (running[kind] === switching.from && now - switching.at < SWITCH_SHOWN_MS))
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
          setNote({ ok: true, text: `Typed ${line} in the Claude Code terminal.` });
        },
        (e: unknown) => {
          abort.current = null;
          setBusy(false);
          // Not typed: the dropdown stays on what Claude Code runs.
          setSwitching(null);
          const text = e instanceof Error ? e.message : String(e);
          // The user's own Cancel before anything was typed is no failure.
          const cancelled = control.signal.aborted && text === NOT_TYPED.cancelled;
          setNote({ ok: cancelled, text: cancelled ? `${text}.` : text });
        },
      );
    };
    const choice = (kind: Kind, options: readonly string[], label: string) => {
      const current = running[kind];
      const pending = pendingOf(kind);
      const shown = current !== null ? visible(current) : "unknown";
      return (
        <select
          aria-label={label}
          className="claude__choice"
          value={RUNNING}
          disabled={busy || off !== null}
          title={off ?? `What Claude Code runs; choosing another types /${kind} in its terminal`}
          onChange={(e) => {
            const to = e.target.value;
            if (to === RUNNING) return;
            send(`/${kind} ${to}`, { kind, to });
          }}
        >
          <option value={RUNNING}>{pending !== null ? `${shown} → ${pending}…` : shown}</option>
          <optgroup label="Switch to">
            {options.map((o) => (
              <option key={o} value={o}>
                {isRunning(kind, o, current) ? `${o} (running)` : o}
              </option>
            ))}
          </optgroup>
        </select>
      );
    };
    const tone = hook ? stateTone(hook) : { tone: "other" as const, icon: "–" };
    const age = data ? now - data.capturedAt : null;
    const stale = age !== null && age > STALE_FACTS_MS;
    const stateText = state && state.charAt(0).toUpperCase() + state.slice(1);
    const used =
      data?.contextUsed !== null && data?.contextUsed !== undefined
        ? Math.min(100, Math.max(0, Math.round(data.contextUsed)))
        : null;
    return (
      <div className="claude" ref={root}>
        {stateText && tone && (
          <button
            type="button"
            className={`claude__state claude__state--${tone.tone}`}
            aria-label={`Claude Code: ${stateText}`}
            title="Go to the Claude Code terminal"
            onClick={() => deps.focusTerminal?.(projectId)}
          >
            <span className="claude__state-icon" aria-hidden="true">
              {tone.icon}
            </span>
            {stateText}
          </button>
        )}
        {silentSince !== null && (
          <p className="widget__note">
            {silentHooksNote(version?.since === silentSince ? version.version : undefined)}
          </p>
        )}
        <dl className={`claude__facts${stale ? " claude__facts--stale" : ""}`}>
          <dt>Model</dt>
          <dd>{choice("model", models ?? MODELS, "Model")}</dd>
          <dt>Effort</dt>
          <dd>{choice("effort", efforts ?? EFFORTS, "Effort")}</dd>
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
                <span className="claude__context-text">{used}% used</span>
              </>
            ) : (
              <span className="claude__context-text">unknown</span>
            )}
            <button
              type="button"
              className="claude__compact"
              disabled={busy || off !== null}
              title={
                off ?? "Types /compact: Claude Code summarizes the conversation to free context"
              }
              onClick={() => send("/compact")}
            >
              Compact
            </button>
          </dd>
          {data && (data.model || data.contextUsed !== null) && (
            <>
              <dt>As of</dt>
              <dd title={new Date(data.capturedAt).toLocaleString()}>
                {ageText(data.capturedAt, now)}
                {stale ? " (may be out of date)" : ""}
              </dd>
            </>
          )}
        </dl>
        {from === "other" && (
          <p className="widget__note">
            The latest statusline snapshot is from another Claude Code session, not this project's:
            its model and context are not shown here.
          </p>
        )}
        {from === "latest" && data?.model && (
          <p className="widget__note">
            From the latest Claude Code statusline of any session; it may be another project's.
          </p>
        )}
        {from !== "other" && !data?.model && (
          <>
            <p className="widget__note">
              {deps.usageHookMoved?.()
                ? USAGE_HOOK_MOVED
                : "Model, effort and context come from Claude Code's statusline: install the usage hook in Settings › Claude usage."}
            </p>
            <SettingsButton projectId={projectId} openView={openView} link={USAGE_SETTINGS} />
          </>
        )}
        {busy && (
          <div className="claude__row claude__waiting">
            <span role="status" className="widget__note">
              Waiting for Claude Code to be idle…
            </span>
            <button
              type="button"
              ref={cancelButton}
              title="Stop waiting: nothing is typed"
              onClick={() => abort.current?.abort()}
            >
              Cancel
            </button>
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
      </div>
    );
  }

  return defineWidget<{ snapshot: UsageSnapshot | null }>({
    id: "claude",
    title: "Claude",
    source: () => deps.snapshot,
    emptyText: "",
    Body: ClaudeBody,
  });
}
