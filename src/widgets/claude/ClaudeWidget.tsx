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
import { useEffect, useState } from "react";
import type { ClaudeStatus, UsageSnapshot } from "../../ipc/types";
import type { Source } from "../../state/sources";
import { visible } from "../git/visible";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";

export interface ClaudeWidgetDeps {
  /** The usage snapshot (model, effort, context), shared with the statusbar. */
  snapshot: Source<{ snapshot: UsageSnapshot | null }>;
  /** Types a slash command into the project's Claude terminal under the safe-send rules; rejects with the reason. */
  send(projectId: string, line: string): Promise<void>;
  /** The hook status of the project's Claude Code; null when it does not run there or has no hooks. */
  hookStatus?(projectId: string): ClaudeStatus | null;
}

/** What the widget says about Claude Code's state from its hooks; null without hook data. */
export function stateLabel(c: ClaudeStatus | null): string | null {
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
      return c.event === null
        ? "unknown (no event from Claude Code yet)"
        : "unknown (after Esc or Ctrl+C, until Claude Code's next event)";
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
): { facts: UsageSnapshot | null; from: "session" | "latest" | "other" } {
  const session = hook?.sessionId ?? null;
  if (hook?.usage && (session === null || hook.usage.sessionId === session))
    return { facts: hook.usage, from: "session" };
  if (session === null) return { facts: shared, from: "latest" };
  if (shared && shared.sessionId === session) return { facts: shared, from: "session" };
  return { facts: null, from: "other" };
}

/** Models offered: Claude Code's aliases for the latest model of each kind (`claude --help`, `/model`). */
export const MODELS = ["default", "opus", "sonnet", "haiku", "fable"] as const;
/** Effort levels offered: `/effort`'s (Claude Code says so in its terminal when a model does not take one). */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max", "auto"] as const;

/** The dropdowns' own value for "what Claude Code runs now": choosing it again sends nothing. */
const RUNNING = "";
/** How long a sent choice is shown as "switching" while the statusline has not reported it yet. */
export const SWITCH_SHOWN_MS = 30_000;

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
  }: WidgetBodyProps<{ snapshot: UsageSnapshot | null }>) {
    const [hook, setHook] = useState<ClaudeStatus | null>(
      () => deps.hookStatus?.(projectId) ?? null,
    );
    const { facts: data, from } = sessionFacts(view.snapshot, hook);
    const [busy, setBusy] = useState(false);
    const [switching, setSwitching] = useState<Switch | null>(null);
    const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
    const [now, setNow] = useState(() => Date.now());
    // The state from the poller's hook status: looked at again every 2 s while shown.
    useEffect(() => {
      const timer = setInterval(() => {
        setHook(deps.hookStatus?.(projectId) ?? null);
        setNow(Date.now());
      }, 2000);
      return () => clearInterval(timer);
    }, [projectId]);
    const state = stateLabel(hook);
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
      setNote(null);
      setBusy(true);
      if (change)
        setSwitching({ ...change, from: running[change.kind], at: Date.now(), typed: false });
      deps.send(projectId, line).then(
        () => {
          setBusy(false);
          if (change)
            setSwitching((s) =>
              s && s.kind === change.kind ? { ...s, typed: true, at: Date.now() } : s,
            );
          setNote({ ok: true, text: `Typed ${line} in the Claude Code terminal.` });
        },
        (e: unknown) => {
          setBusy(false);
          // Not typed: the dropdown stays on what Claude Code runs.
          setSwitching(null);
          setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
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
          disabled={busy}
          title={`What Claude Code runs; choosing another types /${kind} in its terminal`}
          onChange={(e) => {
            const to = e.target.value;
            if (to === RUNNING) return;
            send(`/${kind} ${to}`, { kind, to });
          }}
        >
          <option value={RUNNING}>{pending !== null ? `${shown} → ${pending}…` : shown}</option>
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    };
    return (
      <div className="claude">
        <dl className="claude__facts">
          {state && (
            <>
              <dt>State</dt>
              <dd>{state}</dd>
            </>
          )}
          <dt>Model</dt>
          <dd>{choice("model", MODELS, "Model")}</dd>
          <dt>Effort</dt>
          <dd>{choice("effort", EFFORTS, "Effort")}</dd>
          {data?.contextUsed !== null && data?.contextUsed !== undefined && (
            <>
              <dt>Context</dt>
              <dd>{Math.round(data.contextUsed)}% used</dd>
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
          <p className="widget__note">
            Model, effort and context come from Claude Code's statusline: install the usage hook in
            Settings (Claude usage).
          </p>
        )}
        <div className="claude__row">
          <button
            type="button"
            disabled={busy}
            title="Types /compact: Claude Code summarizes the conversation to free context"
            onClick={() => send("/compact")}
          >
            Compact
          </button>
        </div>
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
