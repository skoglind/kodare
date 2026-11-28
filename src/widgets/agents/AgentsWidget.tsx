// The Agents widget (REQ-AGT-03, AC-M10-05): the Claude Code sessions `claude agents --json` reports — name, short
// ID, working folder (relative when inside the project), kind, state / status and start time. Nothing is inferred: a
// field the CLI does not report is "unknown" or left out. Only the sessions whose canonical folder is inside the
// project root (matched by the backend) are listed (F14-14); at most `workspace.agents.max`, and finished ones (asked
// with `--all`) only with `workspace.agents.showCompleted` (F14-07, -14) — settings, not controls here.
// The header's count is the number of this project's running sessions, the same the list and its summary line count
// (T-CHG-19). The background tasks Claude Code counts in its own footer (subagents, background shells, monitors) run
// inside one session and are no sessions of `claude agents`: the widget says how many the project's Claude Code
// reported at the end of its last turn (from Kodare's hooks), apart from the list.
import { useEffect, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { AgentSession, AgentsList, ClaudeStatus } from "../../ipc/types";
import type { GlobalSettingsStore } from "../../state/settingsStore";
import type { ProjectSettingsStore } from "../../state/projectSettingsStore";
import type { Source } from "../../state/sources";
import { visible } from "../git/visible";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { ageText } from "../WidgetFrame";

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

/** The working folder as shown: relative to `root` when inside it ("." for the root itself). */
export function shownCwd(cwd: string | null, root: string | null): string {
  if (cwd === null) return "unknown folder";
  if (root !== null) {
    if (cwd === root) return ".";
    if (cwd.startsWith(`${root}/`)) return cwd.slice(root.length + 1);
  }
  return cwd;
}

/**
 * The sessions listed for project `projectId`: those in the project, at most `max`; how many there are, and how many
 * sessions of other folders are left out.
 */
export function filtered(sessions: readonly AgentSession[], projectId: string, max: number) {
  const mine = sessions.filter((s) => s.projects.includes(projectId));
  return {
    mine,
    shown: mine.slice(0, Math.max(1, max)),
    more: Math.max(0, mine.length - Math.max(1, max)),
    elsewhere: sessions.length - mine.length,
  };
}

/** A session's identity across the two lists. */
const keyOf = (s: AgentSession): string =>
  s.sessionId ?? s.id ?? (s.pid !== null ? `pid:${s.pid}` : JSON.stringify(s));

/**
 * The header's count: the project's sessions in the live list (`claude agents --json`: the running ones). The
 * summary line above the list says the same number.
 */
export const runningCount = (data: AgentsList, projectId: string): number | null =>
  data.kind === "sessions" ? filtered(data.sessions, projectId, Infinity).mine.length : null;

function startedText(ms: number | null, now: number): string | null {
  if (ms === null) return null;
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${hm} (${ageText(now - ms)})`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface AgentsWidgetDeps {
  source(all: boolean): Source<AgentsList>;
  /** A project's canonical root (for relative folders). */
  rootOf(projectId: string): string | null;
  /** The hook status of the project's Claude Code (its background tasks); null without hooks. */
  hookStatus?(projectId: string): ClaudeStatus | null;
  /** The global settings (`workspace.agents`); without them, the defaults. */
  settings?: GlobalSettingsStore;
  /** Each project's own settings (D-109): its `workspace.agents` wins over the global one. */
  projectSettings?: ProjectSettingsStore;
}

export function agentsWidget(deps: AgentsWidgetDeps): WidgetDefinition {
  function AgentsBody({ projectId, data: current }: WidgetBodyProps<AgentsList>) {
    const own = useStore(
      deps.projectSettings ?? NO_PROJECTS,
      (s) => s.byProject[projectId]?.settings?.workspace.agents,
    );
    const global = useStore(deps.settings ?? NO_SETTINGS, (s) => s.settings?.workspace.agents);
    const f = own ?? global ?? DEFAULT_PREFS;
    // Finished sessions: the `--all` source, shown (and so polled) while the setting is on; until it answers, the
    // running sessions.
    const withCompleted = deps.source(true);
    const all = useSyncExternalStore(withCompleted.store.subscribe, withCompleted.store.getState);
    useEffect(
      () => (f.showCompleted ? withCompleted.show() : undefined),
      [f.showCompleted, withCompleted],
    );
    if (current.kind === "cliMissing")
      return (
        <p className="widget__note">
          Claude Code was not found. The Settings tab shows where Kodare looked for it.
        </p>
      );
    const data =
      f.showCompleted && all.data !== null && all.data.kind === "sessions" ? all.data : current;
    const list = filtered(data.sessions, projectId, f.max);
    // Running: the live list's, as in the header; finished: the `--all` list's others, while it is shown.
    const live = filtered(current.sessions, projectId, Infinity).mine;
    const running = live.length;
    const liveKeys = new Set(live.map(keyOf));
    const finished = data === current ? 0 : list.mine.filter((s) => !liveKeys.has(keyOf(s))).length;
    const sessions = list.shown;
    const root = deps.rootOf(projectId);
    const now = Date.now();
    const tasks = deps.hookStatus?.(projectId)?.backgroundTasks ?? null;
    return (
      <div className="agents">
        <p className="agents__summary" role="status">
          {plural(running, "session runs", "sessions run")} in this project
          {f.showCompleted && `, ${finished} finished`}
          {list.elsewhere > 0 &&
            ` (${plural(list.elsewhere, "session", "sessions")} of other folders not listed)`}
          .
        </p>
        {sessions.length === 0 ? (
          <p className="widget__note">No Claude Code sessions in this project.</p>
        ) : (
          <ul className="agents__list" aria-label="Claude Code sessions">
            {sessions.map((s, i) => {
              const id = s.id ?? s.sessionId;
              const started = startedText(s.startedAt, now);
              const state = s.state ?? s.status;
              return (
                <li key={s.sessionId ?? s.id ?? i} className="agents__row">
                  <span className="agents__name">
                    {s.name !== null ? visible(s.name) : "unnamed"}
                  </span>
                  {id !== null && (
                    <span className="agents__id" title={visible(id)}>
                      {visible(id.slice(0, 8))}
                    </span>
                  )}
                  <span className="agents__state">
                    {state !== null ? visible(state) : "state unknown"}
                    {s.waitingFor !== null && ` (waiting for ${visible(s.waitingFor)})`}
                  </span>
                  <span className="agents__meta">
                    {visible(shownCwd(s.cwd, root))}
                    {s.kind !== null && ` · ${visible(s.kind)}`}
                    {started !== null && ` · started ${started}`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {list.more > 0 && (
          <p className="widget__note">
            {list.more} more not shown (Settings: Agents shown at most {f.max}).
          </p>
        )}
        {tasks !== null && tasks > 0 && (
          <p className="widget__note">
            Claude Code in this project's Claude terminal had{" "}
            {plural(tasks, "background task", "background tasks")} running when its last turn ended
            (subagents, background shells, monitors). They run inside that session, so they are not
            sessions of their own here; Claude Code lists them in its terminal.
          </p>
        )}
      </div>
    );
  }

  return defineWidget<AgentsList>({
    id: "agents",
    title: "Agents",
    source: () => deps.source(false),
    count: runningCount,
    emptyText: "",
    Body: AgentsBody,
  });
}
