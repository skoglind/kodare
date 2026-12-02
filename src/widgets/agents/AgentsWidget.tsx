// The Agents widget (REQ-AGT-03, AC-M10-05): the Claude Code sessions `claude agents --json` reports — name, short
// ID, working folder (relative when inside the project), kind, state / status and start time. Nothing is inferred: a
// field the CLI does not report is "unknown" or left out. Only the sessions whose canonical folder is inside the
// project root (matched by the backend) are listed (F14-14); at most `workspace.agents.max`, and finished ones (asked
// with `--all`) only with `workspace.agents.showCompleted` (F14-07, -14) — settings, not controls here.
// The header's count is the number of this project's running sessions, the same the list and its summary line count
// (T-CHG-19). The background tasks Claude Code counts in its own footer (subagents, background shells, monitors) run
// inside one session and are no sessions of `claude agents`: the widget says how many the project's Claude Code
// reported at the end of its last turn (from Kodare's hooks), apart from the list, in one line (its explanation in
// the tooltip and for screen readers).
// T-INV-53: the session of this project's Claude terminal is matched by the hooks' session id, marked, and shows the
// hooks' state (live), also in the header count and the statusbar (`sessionView.ts`, WB-11). Rows show the state as a
// chip beside the name and are ordered by need: asking, waiting, busy, the rest, finished (WB-13). A row's menu (its
// ⋯ button, a right click, the Menu key or Shift+F10) copies the session ID, `claude --resume <id>` or the job ID to
// the clipboard — nothing is typed anywhere (WB-12, D-196 keeps D-185). "Not found" has an Open Settings button.
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { AgentSession, AgentsList } from "../../ipc/types";
import { toIpcError } from "../../ipc/errors";
import { createClaudeHooks, type ClaudeHooksStore } from "../../state/claudeHooks";
import type { NoticeLevel } from "../../state/notices";
import type { GlobalSettingsStore } from "../../state/settingsStore";
import type { ProjectSettingsStore } from "../../state/projectSettingsStore";
import type { Source } from "../../state/sources";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { visible } from "../git/visible";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { ageText, useNow } from "../WidgetFrame";
import { sessionViews, shellSafeId, type AgentTone, type SessionView } from "./sessionView";

export interface AgentPrefs {
  max: number;
  showCompleted: boolean;
}
const DEFAULT_PREFS: AgentPrefs = { max: 10, showCompleted: false };
const NO_SETTINGS: GlobalSettingsStore = createStore(() => ({
  settings: null,
  version: null,
  widgetsDraft: null,
}));
const NO_PROJECTS: ProjectSettingsStore = createStore(() => ({ byProject: {} }));
const NO_HOOKS: ClaudeHooksStore = createClaudeHooks();

/**
 * The working folder as shown: relative to the canonical `root` when inside it ("." for the root itself), else as the
 * CLI reported it. Inside or not is decided on `canonical`, the folder the backend matched to the projects (links
 * resolved), so a `cwd` reached through a link is relative too (F-M10-A-04); a root of `/` has no `//` prefix.
 */
export function shownCwd(
  cwd: string | null,
  root: string | null,
  canonical: string | null = null,
): string {
  if (cwd === null) return "unknown folder";
  const folder = canonical ?? cwd;
  if (root !== null) {
    if (folder === root) return ".";
    const prefix = root.endsWith("/") ? root : `${root}/`;
    if (folder.startsWith(prefix)) return folder.slice(prefix.length);
  }
  return cwd;
}

/** A session's identity across the two lists. */
const keyOf = (s: AgentSession): string =>
  s.sessionId ?? s.id ?? (s.pid !== null ? `pid:${s.pid}` : JSON.stringify(s));

/**
 * The header's count: the project's sessions in the live list (`claude agents --json`: the running ones), with its
 * Claude terminal's session from the hooks when the list does not have it yet. The summary line says the same number.
 */
export const runningCount = (
  data: AgentsList,
  projectId: string,
  hooks: ClaudeHooksStore = NO_HOOKS,
): number | null =>
  data.kind === "sessions"
    ? sessionViews(data.sessions, projectId, hooks.getState().byProject[projectId]).length
    : null;

/** When a session started: relative in the row, the absolute time in its tooltip (D-196, T-INV-45). */
function startedText(ms: number | null, now: number): { text: string; title: string } | null {
  if (ms === null) return null;
  return {
    text: ageText(Math.max(0, now - ms)),
    title: `Started ${new Date(ms).toLocaleString()}`,
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The chip's icon per tone (the Claude widget's pill: ? asking, ✓ waiting, ⋯ busy). */
const ICON: Record<AgentTone, string> = {
  asking: "?",
  waiting: "✓",
  busy: "⋯",
  other: "–",
  done: "■",
};

/** What the background-task line means (its tooltip and, hidden, its screen-reader text). */
export const TASKS_EXPLAINED =
  "Subagents, background shells and monitors run inside that Claude Code session, so they are not sessions of " +
  "their own here; Claude Code lists them in its terminal.";

/** What the row's menu copies (null: that item is not offered). */
export function copyChoices(
  s: AgentSession,
): { label: string; text: string | null; what: string }[] {
  const session = s.sessionId;
  return [
    { label: "Copy session ID", text: session, what: "the session ID" },
    {
      label: "Copy claude --resume command",
      text: session !== null && shellSafeId(session) ? `claude --resume ${session}` : null,
      what: "the resume command",
    },
    ...(s.id !== null && s.id !== session
      ? [{ label: "Copy job ID", text: s.id, what: "the job ID" }]
      : []),
  ];
}

export interface AgentsWidgetDeps {
  source(all: boolean): Source<AgentsList>;
  /** A project's canonical root (for relative folders). */
  rootOf(projectId: string): string | null;
  /** Each project's Claude terminal's hook status (its session, state and background tasks); none without hooks. */
  hooks?: ClaudeHooksStore;
  /** The global settings (`workspace.agents`); without them, the defaults. */
  settings?: GlobalSettingsStore;
  /** Each project's own settings (D-109): its `workspace.agents` wins over the global one. */
  projectSettings?: ProjectSettingsStore;
  /** Puts text on the clipboard; without it, rows have no menu. */
  copy?(text: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
  /** Settings › Global › Claude Code CLI ("not found"); `keyboard`: the focus moves there. */
  openSettings?(projectId: string, keyboard: boolean): void;
}

interface Menu {
  x: number;
  y: number;
  /** The row's key. */
  key: string;
  view: SessionView;
  name: string;
  /** Opened from the keyboard: the focus goes back to the row's button when it closes. */
  back: HTMLElement | null;
}

export function agentsWidget(deps: AgentsWidgetDeps): WidgetDefinition {
  const hooks = deps.hooks ?? NO_HOOKS;
  /** Per project, the bodies that show the `--all` list now: the header's Refresh asks it again only then
   * (F-M10-R-05). */
  const completedShown = new Map<string, number>();

  function AgentsBody({ projectId, data: current }: WidgetBodyProps<AgentsList>) {
    const own = useStore(
      deps.projectSettings ?? NO_PROJECTS,
      (s) => s.byProject[projectId]?.settings?.workspace.agents,
    );
    const global = useStore(deps.settings ?? NO_SETTINGS, (s) => s.settings?.workspace.agents);
    const hook = useStore(hooks, (s) => s.byProject[projectId] ?? null);
    const f = own ?? global ?? DEFAULT_PREFS;
    const [menu, setMenu] = useState<Menu | null>(null);
    const buttons = useRef(new Map<string, HTMLButtonElement>());
    // Finished sessions: the `--all` source, shown (and so polled) while the setting is on; until it answers, the
    // running sessions.
    const withCompleted = deps.source(true);
    const all = useSyncExternalStore(withCompleted.store.subscribe, withCompleted.store.getState);
    useEffect(() => {
      if (!f.showCompleted) return undefined;
      const hide = withCompleted.show();
      completedShown.set(projectId, (completedShown.get(projectId) ?? 0) + 1);
      return () => {
        hide();
        const n = (completedShown.get(projectId) ?? 1) - 1;
        if (n > 0) completedShown.set(projectId, n);
        else completedShown.delete(projectId);
      };
    }, [f.showCompleted, withCompleted, projectId]);
    // The `--all` list's failure is said like any source's (REQ-WS-03, F-M10-R-05): with data, it is stale with its
    // age; without, the running sessions are shown and the error says why the finished ones are missing.
    const completedFailed = f.showCompleted && all.error !== null;
    const completedNow = useNow(completedFailed && all.updatedAt !== null);
    if (current.kind === "cliMissing")
      return (
        <div className="agents">
          <p className="widget__note">
            Claude Code was not found. Settings › Claude Code CLI shows where Kodare looked for it.
          </p>
          {deps.openSettings && (
            <button
              type="button"
              className="agents__settings"
              onClick={(e) => deps.openSettings!(projectId, e.detail === 0)}
            >
              Open Settings
            </button>
          )}
        </div>
      );
    const data =
      f.showCompleted && all.data !== null && all.data.kind === "sessions" ? all.data : current;
    // Running: the live list's (with the hooks' own session), as in the header; finished: the `--all` list's others,
    // while it is shown.
    const live = sessionViews(current.sessions, projectId, hook);
    const liveKeys = new Set(live.map((v) => keyOf(v.session)));
    const views =
      data === current
        ? live
        : sessionViews(data.sessions, projectId, hook, (s) => !liveKeys.has(keyOf(s)));
    const finished = views.filter((v) => v.tone === "done").length;
    const max = Math.max(1, f.max);
    const shown = views.slice(0, max);
    const more = views.length - shown.length;
    const elsewhere = data.sessions.filter((s) => !s.projects.includes(projectId)).length;
    const root = deps.rootOf(projectId);
    const now = Date.now();
    const completedNote = !completedFailed ? null : all.data !== null && all.updatedAt !== null ? (
      <p className="widget__note widget__note--stale" role="status">
        Could not refresh the finished sessions: {visible(all.error!)}. Showing what was read{" "}
        {ageText(Math.max(0, completedNow - all.updatedAt))}.
      </p>
    ) : (
      <p className="widget__note widget__note--error" role="alert">
        Could not list the finished sessions: {visible(all.error!)}. Showing the running ones.
      </p>
    );
    const tasks = hook?.backgroundTasks ?? null;

    const copy = (text: string, what: string) =>
      deps.copy?.(text).then(
        () => deps.notify?.(`Copied ${what}.`, "info"),
        (e: unknown) => deps.notify?.(`Could not copy ${what}: ${toIpcError(e).message}`),
      );
    const items = (view: SessionView): MenuItem[] =>
      copyChoices(view.session).map((c) => ({
        label: c.label,
        disabled: c.text === null,
        onSelect: () => (c.text !== null ? void copy(c.text, c.what) : undefined),
      }));
    const openFrom = (
      button: HTMLElement,
      key: string,
      view: SessionView,
      name: string,
      keyboard: boolean,
    ) => {
      const r = button.getBoundingClientRect();
      setMenu({ x: r.left, y: r.bottom, key, view, name, back: keyboard ? button : null });
    };
    const onRowKey = (
      e: KeyboardEvent<HTMLElement>,
      key: string,
      view: SessionView,
      name: string,
    ) => {
      if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
      const button = buttons.current.get(key);
      if (!button) return;
      e.preventDefault();
      openFrom(button, key, view, name, true);
    };

    return (
      <div className="agents">
        {completedNote}
        <p className="agents__summary" role="status">
          {plural(live.length, "session runs", "sessions run")} in this project
          {data !== current && `, ${finished} finished`}
          {elsewhere > 0 &&
            ` (${plural(elsewhere, "session", "sessions")} of other folders not listed)`}
          .
        </p>
        {shown.length === 0 ? (
          <p className="widget__note">No Claude Code sessions in this project.</p>
        ) : (
          <ul className="agents__list" aria-label="Claude Code sessions">
            {shown.map((view, i) => {
              const s = view.session;
              const key = s.sessionId ?? s.id ?? String(i);
              const id = s.id ?? s.sessionId;
              const started = startedText(s.startedAt, now);
              const name =
                s.name !== null ? visible(s.name) : view.hookOnly ? "Claude terminal" : "unnamed";
              const meta = [
                view.own ? "this project's Claude terminal" : null,
                view.hookOnly
                  ? "not listed by claude agents yet"
                  : visible(shownCwd(s.cwd, root, s.canonicalCwd)),
                s.kind !== null ? visible(s.kind) : null,
                started !== null ? `started ${started.text}` : null,
              ].filter((x) => x !== null);
              return (
                <li
                  key={key}
                  className={`agents__row${view.own ? " agents__row--own" : ""}`}
                  onContextMenu={(e) => {
                    if (!deps.copy) return;
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, key, view, name, back: null });
                  }}
                  onKeyDown={(e) => onRowKey(e, key, view, name)}
                >
                  <span className="agents__name">{name}</span>
                  <span
                    className={`agents__state agents__state--${view.tone}`}
                    title={
                      view.own && !view.hookOnly && view.state !== (s.state ?? s.status)
                        ? `From this project's Claude terminal (claude agents says ${visible(s.state ?? s.status ?? "nothing")})`
                        : view.own
                          ? "From this project's Claude terminal"
                          : "As claude agents reports it"
                    }
                  >
                    <span className="agents__state-icon" aria-hidden="true">
                      {ICON[view.tone]}
                    </span>
                    {visible(view.state)}
                  </span>
                  {deps.copy ? (
                    <button
                      type="button"
                      className="agents__menu"
                      aria-label={`Actions for ${name}`}
                      aria-haspopup="menu"
                      aria-expanded={menu?.key === key}
                      title="Copy the session ID or the resume command"
                      ref={(b) => {
                        if (b) buttons.current.set(key, b);
                        else buttons.current.delete(key);
                      }}
                      onClick={(e) => openFrom(e.currentTarget, key, view, name, e.detail === 0)}
                    >
                      ⋯
                    </button>
                  ) : (
                    <span />
                  )}
                  <span className="agents__meta" title={started?.title}>
                    {id !== null && (
                      <span className="agents__id" title={visible(id)}>
                        {visible(id.slice(0, 8))}
                      </span>
                    )}
                    {id !== null && meta.length > 0 && " · "}
                    {meta.join(" · ")}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {more > 0 && (
          <p className="widget__note">
            {more} more not shown (Settings: Agents shown at most {f.max}).
          </p>
        )}
        {tasks !== null && tasks > 0 && (
          <p className="widget__note agents__tasks" title={TASKS_EXPLAINED}>
            Claude terminal: {plural(tasks, "background task", "background tasks")} at its last
            turn&apos;s end
            <span className="visually-hidden"> ({TASKS_EXPLAINED})</span>
          </p>
        )}
        {menu && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            label={`Actions for ${menu.name}`}
            items={items(menu.view)}
            onClose={() => {
              const back = menu.back;
              setMenu(null);
              back?.focus();
            }}
          />
        )}
      </div>
    );
  }

  return defineWidget<AgentsList>({
    id: "agents",
    title: "Agents",
    source: () => deps.source(false),
    count: (data, projectId) => runningCount(data, projectId, hooks),
    refreshAlso: (projectId) => {
      if (completedShown.has(projectId)) deps.source(true).trigger();
    },
    countAlso: hooks,
    emptyText: "",
    Body: AgentsBody,
  });
}
