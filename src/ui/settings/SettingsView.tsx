// The Settings view (REQ-SET-01, REQ-WS-04, AC-M9-16; F14-13): the "Settings" tab in Documents. Two tabs (D-110,
// D-111): Project — the widgets of that project (a subgroup per widget with its show checkbox, ↑ / ↓ for the
// Workspace order, and that widget's own settings: Jira's site, filter and token, the Agents limits, GitHub's) and
// This project (its trust, its AI workspace with state and actions (T-M5-08), Kodare's section of its KODARE.md,
// D-107), all in its `.kodare/settings.json`; Global — General (terminals, files, the AI workspace default (F-M5-10),
// shortcuts) and Claude Code. Every key Kodare may write is here — but the few left to the file by hand (DEC-000040)
// — and saved as it changes, with the preserving write (T-M9-01) against the file as it was read; a file changed on
// disk meanwhile is refused and said so (AC-M9-03). The Jira connection is saved with its own button (it is tested
// together). Keys that run programs stay hand-edited (D-077).
import { DecisionAutoSection } from "./DecisionAutoSection";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  createAutosave,
  GeneralSettings,
  Note,
  SaveNote,
  SaveStatusContext,
  ShortcutSettings,
  Sub,
  type GeneralPart,
  type OnState,
  type SaveStatus,
} from "./GeneralSettings";
import { SettingsFilesSection, type SettingsFilesServices } from "./SettingsFilesSection";
import { ClaudeMdSection } from "../integration/ClaudeMdSection";
import { InitPromptSection, type InitPromptServices } from "./InitPromptSection";
import {
  AgentsChoices,
  KodareMdSettings,
  ProjectGithubSettings,
  ProjectTrustControl,
  type ProjectSettingsServices,
} from "./ProjectSettings";
import { ProjectSearchSettings } from "./ProjectSearchSettings";
import { ProjectExcludeSettings } from "./ProjectExcludeSettings";
import { useWidgetScope, type WidgetScope } from "./widgetScope";
import { AiWorkspaceSection } from "./AiWorkspaceSection";
import { IntegrationSection } from "../integration/IntegrationSection";
import { SharedConfigSection } from "./SharedConfigSection";
import { DialogButton } from "../common/DialogCard";
import { useStore } from "zustand";
import {
  clearSettingsSectionRequest,
  clearSettingsTabRequest,
  settingsTabRequest,
} from "./fieldDrafts";
import { toIpcError } from "../../ipc/errors";
import type {
  ClaudeInfo,
  ClaudeTest,
  SettingPatch,
  StatuslineStatus,
  TokenStatus,
  JiraTest,
  WidgetId,
  WidgetSetting,
} from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { notSetUpText } from "../../widgets/jira/setup";
import { TESTED_CLAUDE_CODE } from "../../widgets/claude/claudeCompat";
import { isOwnTab, TAB_WIDGETS } from "../../widgets/registry";
import { DEFAULT_WIDGETS, type GlobalSettingsStore } from "../../state/settingsStore";
import type { ProjectSettingsState } from "../../state/projectSettingsStore";
import { createStore } from "zustand/vanilla";
import { useStatusNote } from "./statusNote";
import { requestGuide } from "../guide/guideRequest";

export interface SettingsViewServices {
  store: GlobalSettingsStore;
  /** Writes; resolves when the settings store shows the written file. */
  write(patch: SettingPatch[], baseline: string | null): Promise<void>;
  /** The Claude Code CLI: where, which version, and a test (T-M10-01); without it the section shows the settings only. */
  claude?: { info(): Promise<ClaudeInfo>; test(): Promise<ClaudeTest> };
  /** "Test connection" (`GET /myself`, T-M11-06) with project `projectId`'s Jira site (D-111). */
  jiraTest?(projectId: string): Promise<JiraTest>;
  /** The token of project `projectId`'s Jira site: set, delete, where it comes from (T-M11-01, D-111); never read
   * back. `set` takes the site's host as shown (refused when the site is another one now); `confirmSite` confirms a
   * site only the project's file names (J4). */
  jiraToken?: {
    status(projectId: string): Promise<TokenStatus>;
    set(token: string, host: string, projectId: string): Promise<TokenStatus>;
    remove(projectId: string): Promise<TokenStatus>;
    confirmSite(host: string, projectId: string): Promise<TokenStatus>;
  };
  /** Opens a link in the system's browser (the Atlassian token page); without it the address is plain text. */
  openUrl?(url: string): Promise<void>;
  /** The project's own settings (D-103); without it the view shows the global settings only. */
  project?: ProjectSettingsServices;
  /** Where the settings files are, and showing or opening one (SET-05); without it the section is not shown. */
  files?: SettingsFilesServices;
  /** Claude usage: the statusline hook in `~/.claude/settings.json` (T-M13-02). */
  usage?: {
    status(): Promise<StatuslineStatus>;
    install(version: string | null): Promise<StatuslineStatus>;
    uninstall(version: string | null): Promise<StatuslineStatus>;
  };
  /** The workspace-initialization prompt: bundled or the user's copy (TASK-000072); without it the section is not
   * shown. */
  initPrompt?: InitPromptServices;
}

const NO_PATTERNS: readonly string[] = [];

export const WIDGET_TITLES: Record<WidgetId, string> = {
  decisions: "Decisions",
  tasks: "Tasks",
  jira: "Jira",
  github: "GitHub",
  git: "Git",
  agents: "Agents",
  claude: "Claude",
  activity: "Activity",
  changelog: "Changelog",
  tasksTab: "Tasks tab",
  decisionsTab: "Decisions tab",
};

export function SettingsView(props: {
  services: SettingsViewServices;
  /** The project whose Documents show this tab (its own settings, D-103). */
  projectId?: string;
}) {
  // The last save's outcome, said next to the control that changed (SET-03).
  const [status, setStatus] = useState<SaveStatus | null>(null);
  const setState: OnState = useCallback((state, at) => setStatus({ state, at }), []);
  return (
    <SaveStatusContext.Provider value={status}>
      <SettingsBody {...props} setState={setState} />
    </SaveStatusContext.Provider>
  );
}

function SettingsBody({
  services,
  projectId,
  setState,
}: {
  services: SettingsViewServices;
  projectId?: string;
  setState: OnState;
}) {
  const project = services.project && projectId !== undefined ? services.project : undefined;
  // Two tabs (D-110): Project (this project's own choices) and Global (everything shared, and the widgets' defaults).
  const [tab, setTab] = useState<"project" | "global">(project ? "project" : "global");
  const shown = project ? tab : "global";
  // A close question's "Show" asks for a tab (T-INV-05, RV-03 rest).
  const wanted = useStore(settingsTabRequest, (s) =>
    projectId !== undefined ? s.want[projectId] : undefined,
  );
  useEffect(() => {
    if (wanted === undefined || projectId === undefined) return;
    setTab(wanted);
    clearSettingsTabRequest(projectId);
  }, [wanted, projectId]);
  // A section asked for (the statusbar's usage field → Claude usage, T-INV-51): scrolled to once its tab shows; a
  // section the tab does not have (no usage services) is given up.
  const root = useRef<HTMLDivElement>(null);
  const section = useStore(settingsTabRequest, (s) =>
    projectId !== undefined ? s.section[projectId] : undefined,
  );
  useEffect(() => {
    if (section === undefined || projectId === undefined) return;
    if (wanted !== undefined || shown !== section.tab) return;
    const heading = root.current?.querySelector<HTMLElement>(`[id="${section.id}"]`);
    if (heading) {
      (heading.closest("section") ?? heading).scrollIntoView?.({ block: "start" });
      if (section.focus) {
        heading.tabIndex = -1;
        heading.focus();
      }
    }
    clearSettingsSectionRequest(projectId);
  }, [section, projectId, shown, wanted]);
  const projectScope = useWidgetScope(services, projectId);
  // The global exclude patterns, shown beside a project's own (SET-07).
  const globalExclude = useStore(
    services.store,
    (s) => s.settings?.explorer.exclude ?? NO_PATTERNS,
  );
  const save = useMemo(() => createAutosave(services), [services]);
  const general = (part: GeneralPart) => (
    <GeneralSettings services={services} save={save} onState={setState} part={part} />
  );
  const tabButton = (id: "project" | "global", label: string) => (
    <button
      type="button"
      role="tab"
      id={`settings-tab-${id}`}
      aria-selected={shown === id}
      aria-controls="settings-tabpanel"
      className={`settings__tab${shown === id ? " settings__tab--active" : ""}`}
      onClick={() => setTab(id)}
    >
      {label}
    </button>
  );

  return (
    <div className="settings" ref={root}>
      <h2 className="settings__title">Settings</h2>
      {project && projectId !== undefined && (
        <div className="settings__tabs" role="tablist" aria-label="Settings">
          {tabButton("project", `Project: ${visible(project.name(projectId))}`)}
          {tabButton("global", "Global")}
        </div>
      )}
      {/* SET-11: one cue for how changes are kept. */}
      <p className="settings__note">
        Saved as you change them (a text field when you leave it or press Enter). Jira has a Save
        button of its own.
      </p>
      <div
        id="settings-tabpanel"
        data-settings-tab={shown}
        role={project ? "tabpanel" : undefined}
        aria-labelledby={project ? `settings-tab-${shown}` : undefined}
      >
        {shown === "global" ? (
          <>
            <p className="settings__note">
              For every project. The widgets and a project&apos;s AI workspace folder are set per
              project{project ? ", in the Project tab" : ": open Settings in a project"}.
            </p>
            {/* TASK-000087: the setup guide again, over these same settings. */}
            <div className="settings__row settings__guide">
              <span className="settings__label">
                Setup guide
                <span className="settings__hint">These settings and the widgets, step by step</span>
              </span>
              <span className="settings__control">
                <button type="button" onClick={requestGuide}>
                  Run the guide…
                </button>
              </span>
            </div>
            <Group id="settings-group-general" title="General">
              {general("appearance")}
              {general("terminal")}
              {general("explorer")}
              {general("documents")}
              {general("aiWorkspace")}
              {general("system")}
              <ShortcutSettings services={services} save={save} onState={setState} />
              {services.files && <SettingsFilesSection files={services.files} />}
            </Group>
            <Group id="settings-group-claude" title="Claude Code">
              {general("claude")}
              <ClaudeSection services={services} />
              <Sub id="settings-agents-refresh" title="Agents widget refresh">
                {general("agents")}
              </Sub>
              {services.usage && <UsageSection usage={services.usage} />}
              {services.initPrompt && <InitPromptSection prompt={services.initPrompt} />}
            </Group>
          </>
        ) : (
          project &&
          projectId !== undefined && (
            <>
              <p className="settings__note">
                For {visible(project.name(projectId))} only. What is shared with the project is in
                its <code>.kodare/config.json</code>; the rest stays on this machine.
              </p>
              <WidgetsGroup
                scope={projectScope}
                onState={setState}
                footer={
                  <WidgetDefaults
                    services={services}
                    projectId={projectId}
                    scope={projectScope}
                    saveGlobal={save}
                    onState={setState}
                  />
                }
                own={(id) =>
                  id === "jira" ? (
                    <JiraSection services={services} scope={projectScope} projectId={projectId} />
                  ) : id === "agents" ? (
                    <AgentsChoices scope={projectScope} onState={setState} />
                  ) : id === "github" ? (
                    <ProjectGithubSettings projectId={projectId} services={project} />
                  ) : id === "tasks" || id === "tasksTab" ? (
                    <Note
                      about={WIDGET_TITLES[id]}
                      more="Claude Code's first task or Initialize structure creates the folder."
                    >
                      {id === "tasks"
                        ? "In progress, blocked, in review and the next in the backlog."
                        : "All the tasks."}{" "}
                      Shown once the AI workspace has a <code>tasks/</code> folder.
                    </Note>
                  ) : id === "decisionsTab" ? (
                    <p className="settings__note">
                      The decisions waiting for you and the answered ones. Shown once the AI
                      workspace has a <code>decisions/</code> folder.
                    </p>
                  ) : id === "decisions" && project.decisionAuto ? (
                    <DecisionAutoSection projectId={projectId} auto={project.decisionAuto} />
                  ) : null
                }
              />
              <Group id="settings-group-project" title="This project">
                {project.integration && (
                  <Sub
                    id="settings-project-integration"
                    title="Integration"
                    more="Kodare's parts of this project: its AI workspace, KODARE.md and Kodare's block in CLAUDE.md."
                  >
                    <IntegrationSection projectId={projectId} services={project.integration} />
                  </Sub>
                )}
                {project.trust && (
                  <Sub id="settings-project-trust" title="Trust">
                    <ProjectTrustControl projectId={projectId} trust={project.trust} />
                  </Sub>
                )}
                <AiWorkspaceSection
                  projectId={projectId}
                  services={project}
                  settings={projectScope.settings}
                  onState={setState}
                />
                {/* DEC-000040 `files_search`: both decide what search and the Files tab show. */}
                <Sub id="settings-project-files-search" title="Files and search">
                  <ProjectSearchSettings projectId={projectId} services={project} />
                  <ProjectExcludeSettings
                    projectId={projectId}
                    services={project}
                    global={globalExclude}
                    onState={setState}
                  />
                </Sub>
                <SharedConfigSection projectId={projectId} services={project} />
                {services.files && (
                  <SettingsFilesSection files={services.files} projectId={projectId} />
                )}
                {project.kodareMd && (
                  <Sub
                    id="settings-kodare-md"
                    title="KODARE.md"
                    more="Instructions for AI agents working in this project, in its root folder (in .kodare/ when it uses the Kodare layout)."
                  >
                    <KodareMdSettings
                      projectId={projectId}
                      drafts={project.kodareMd}
                      open={project.openKodareMd}
                    />
                  </Sub>
                )}
                {project.claudeMd && (
                  <Sub
                    id="settings-claude-md"
                    title="CLAUDE.md"
                    more={
                      "Claude Code reads the project's CLAUDE.md at start. Kodare's block at its end points it to " +
                      "KODARE.md, the AI workspace, decisions, tasks and the worklog; the rest of the file is yours. " +
                      "In the Kodare layout the block is in .claude/CLAUDE.md and imports .kodare/KODARE.md, so the " +
                      "project's own CLAUDE.md is not touched."
                    }
                  >
                    <ClaudeMdSection projectId={projectId} services={project.claudeMd} />
                  </Sub>
                )}
              </Group>
            </>
          )
        )}
      </div>
    </div>
  );
}

/**
 * The Widgets group: a subgroup per widget with its show checkbox as the title (and ↑ / ↓ for the Workspace order),
 * then that widget's own settings (`own`). Read and written in `scope`: the project's file or the global one.
 */
function WidgetsGroup({
  scope,
  onState,
  own,
  footer,
}: {
  scope: WidgetScope;
  onState: OnState;
  own(id: WidgetId): ReactNode;
  /** Below the lists: the default for new projects and "Copy from" (T-INV-52). */
  footer?: ReactNode;
}) {
  const widgets = scope.settings?.workspace.widgets ?? DEFAULT_WIDGETS;
  /** Saves the list; the outcome is said at the widget that changed (`id`, SET-03). */
  const put = (next: readonly WidgetSetting[], id: WidgetId) => {
    const at = widgetAt(id);
    onState({ kind: "saving" }, at);
    void scope.save([{ key: "workspace.widgets", value: next }]).then((s) => onState(s, at));
  };
  // Order matters only in the Workspace tab: the widgets with a tab of their own are only turned on or off (source 15,
  // D-099). Moving swaps a widget with its Workspace neighbour; the others keep their places in the list.
  // TASK-000051: the Tasks and Decisions tabs are turned on or off on their own, listed first among the tabs (they
  // come right after Workspace); their widgets stay in the Workspace list.
  const inWorkspace = widgets.filter((w) => !TAB_WIDGETS.includes(w.id) && !isOwnTab(w.id));
  const inTabs = [
    ...widgets.filter((w) => w.id === "tasksTab"),
    ...widgets.filter((w) => w.id === "decisionsTab"),
    ...widgets.filter((w) => TAB_WIDGETS.includes(w.id)),
  ];
  const move = (k: number, by: -1 | 1) => {
    const a = inWorkspace[k];
    const b = inWorkspace[k + by];
    if (!a || !b) return;
    put(
      widgets.map((w) => (w.id === a.id ? b : w.id === b.id ? a : w)),
      a.id,
    );
  };
  /** One widget's subgroup: its show checkbox as the title (with ↑ / ↓ in Workspace), then its settings. */
  const widget = (w: WidgetSetting, k: number | null) => {
    const titleId = `settings-widget-${w.id}`;
    const title = WIDGET_TITLES[w.id] ?? w.id;
    return (
      <li key={w.id} className="settings__widget">
        <section aria-labelledby={titleId}>
          <div className="settings__widget-head">
            <h4 id={titleId} className="settings__subtitle">
              <label>
                <input
                  type="checkbox"
                  checked={w.visible}
                  onChange={(e) =>
                    put(
                      widgets.map((x) => (x.id === w.id ? { ...x, visible: e.target.checked } : x)),
                      w.id,
                    )
                  }
                />{" "}
                {title}
              </label>
            </h4>
            {k !== null && (
              <span className="settings__order">
                <button
                  type="button"
                  aria-label={`Move ${title} up`}
                  disabled={k === 0}
                  onClick={() => move(k, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move ${title} down`}
                  disabled={k === inWorkspace.length - 1}
                  onClick={() => move(k, 1)}
                >
                  ↓
                </button>
              </span>
            )}
          </div>
          <SaveNote at={widgetAt(w.id)} />
          {own(w.id)}
        </section>
      </li>
    );
  };

  return (
    <Group id="settings-widgets" title="Widgets">
      <p className="settings__note">In the Workspace tab, in this order:</p>
      <ol className="settings__widgets" aria-label="Widgets in Workspace">
        {inWorkspace.map((w, k) => widget(w, k))}
      </ol>
      {inTabs.length > 0 && (
        <>
          <p className="settings__note">In tabs of their own, beside Workspace:</p>
          <ul className="settings__widgets" aria-label="Widgets in tabs of their own">
            {inTabs.map((w) => widget(w, null))}
          </ul>
        </>
      )}
      {footer}
    </Group>
  );
}

/** Two widget lists choose the same widgets in the same order. */
const sameWidgets = (a: readonly WidgetSetting[], b: readonly WidgetSetting[]): boolean =>
  a.length === b.length && a.every((w, i) => w.id === b[i]!.id && w.visible === b[i]!.visible);

/**
 * The widgets of new projects (T-INV-52, WB-35, DEC-000014 `widget_defaults`: "a default, and copying from another
 * project"). "Use these choices for new projects" writes this project's list to the global file, which every project
 * without a list of its own follows (D-111 keeps the choices per project otherwise); "Copy from" puts another open
 * project's list in this project's file.
 */
function WidgetDefaults({
  services,
  projectId,
  scope,
  saveGlobal,
  onState,
}: {
  services: SettingsViewServices;
  projectId: string;
  scope: WidgetScope;
  saveGlobal: ReturnType<typeof createAutosave>;
  onState: OnState;
}) {
  const project = services.project;
  const selectId = useId();
  const mine = scope.settings?.workspace.widgets ?? DEFAULT_WIDGETS;
  const global = useStore(services.store, (s) => s.settings?.workspace.widgets ?? DEFAULT_WIDGETS);
  // The other open projects whose settings are read (one string, so the selection is stable between renders).
  const othersKey = useStore(project?.store ?? NO_PROJECT_SETTINGS, (s) =>
    Object.keys(s.byProject)
      .filter((id) => id !== projectId && s.byProject[id]?.settings !== undefined)
      .join("\n"),
  );
  const others = othersKey === "" ? [] : othersKey.split("\n");
  const [from, setFrom] = useState("");
  const source = others.includes(from) ? from : (others[0] ?? "");
  const isDefault = sameWidgets(mine, global);
  const useForNew = () => {
    onState({ kind: "saving" }, DEFAULTS_AT);
    void saveGlobal("workspace.widgets", mine).then((s) => onState(s, DEFAULTS_AT));
  };
  const copy = () => {
    const theirs = project?.store.getState().byProject[source]?.settings?.workspace.widgets;
    if (!theirs) return;
    onState({ kind: "saving" }, COPY_AT);
    void scope.save([{ key: "workspace.widgets", value: theirs }]).then((s) => onState(s, COPY_AT));
  };
  return (
    <Sub
      id="settings-widgets-defaults"
      title="New projects"
      more="A project that has not chosen its own widgets shows the default."
    >
      <p className="settings__note">
        {isDefault ? "These choices are the default." : "These choices differ from the default."}
      </p>
      <div className="settings__actions">
        <button type="button" disabled={isDefault} onClick={useForNew}>
          Use these choices for new projects
        </button>
        <SaveNote at={DEFAULTS_AT} />
      </div>
      {project && others.length > 0 && (
        <div className="settings__actions">
          <label htmlFor={selectId}>Copy the widgets from</label>
          <select id={selectId} value={source} onChange={(e) => setFrom(e.target.value)}>
            {others.map((id) => (
              <option key={id} value={id}>
                {visible(project.name(id))}
              </option>
            ))}
          </select>
          <button type="button" onClick={copy}>
            Copy
          </button>
          <SaveNote at={COPY_AT} />
        </div>
      )}
    </Sub>
  );
}

const NO_PROJECT_SETTINGS = createStore<ProjectSettingsState>(() => ({ byProject: {} }));
const DEFAULTS_AT = "workspace.widgets.defaults";
const COPY_AT = "workspace.widgets.copy";

/** Where a widget's save outcome is said (its subgroup's head). */
const widgetAt = (id: WidgetId) => `workspace.widgets.${id}`;

/** A group of the Settings view (D-105): a titled region holding subgroups. */
function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="settings__section settings__group" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  );
}

const SOURCES: Record<"setting" | "path" | "installer", string> = {
  setting: "claude.path",
  path: "found on PATH",
  installer: "~/.local/bin (official installer)",
};

/**
 * Claude Code CLI (AC-M10-01): where it is, its version, the version Kodare was tested with (T-INV-31b), and "Test"
 * (`claude agents --json`).
 */
export function ClaudeSection({ services }: { services: SettingsViewServices }) {
  const settings = useStore(services.store, (s) => s.settings);
  const [info, setInfo] = useState<ClaudeInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [test, setTest] = useState<ClaudeTest | "running" | null>(null);
  const cli = services.claude;
  // Only the newest reply is shown (F-M10-Q-05).
  const asked = useRef(0);
  const load = useCallback(() => {
    if (!cli) return;
    const n = ++asked.current;
    setInfoError(null);
    cli.info().then(
      (i) => n === asked.current && setInfo(i),
      (e: unknown) => n === asked.current && setInfoError(toIpcError(e).message),
    );
  }, [cli]);
  // Asked again when the settings change (claude.path).
  useEffect(load, [load, settings?.claude.path]);
  const runTest = () => {
    if (!cli) return;
    setTest("running");
    cli
      .test()
      .then(setTest, (e: unknown) => setTest({ ok: false, message: toIpcError(e).message }));
  };
  const d = info?.discovery;
  return (
    <Sub id="settings-claude" title="Claude Code CLI">
      <dl className="settings__values">
        <dt>Program</dt>
        <dd>
          {!cli
            ? (settings?.claude.path ?? "found on PATH or in ~/.local/bin")
            : infoError !== null
              ? `N/A (${infoError})`
              : !d
                ? "…"
                : d.kind === "found"
                  ? `${visible(d.path)} (${SOURCES[d.source]})`
                  : d.configured !== null
                    ? `not found: ${d.configured} is not an executable file`
                    : "not found (not on PATH, not in ~/.local/bin)"}
        </dd>
        {cli && d?.kind === "found" && (
          <>
            <dt>Version</dt>
            <dd>
              {info?.version ?? `unknown${info?.problem ? ` (${visible(info.problem)})` : ""}`}
            </dd>
          </>
        )}
        <dt>Tested with</dt>
        <dd title="What Kodare reads of Claude Code: its hooks, dialogs and claude agents --json.">
          Claude Code {TESTED_CLAUDE_CODE}
          {info?.version && info.version !== TESTED_CLAUDE_CODE
            ? "; another version may have changed what Kodare reads"
            : ""}
        </dd>
      </dl>
      {cli && (
        <div className="settings__actions">
          <button type="button" disabled={test === "running"} onClick={runTest}>
            {test === "running" ? "Testing…" : "Test"}
          </button>
          {test !== null && test !== "running" && (
            <span
              className={`settings__status${test.ok ? "" : " settings__status--error"}`}
              role={test.ok ? "status" : "alert"}
            >
              {test.message}
            </span>
          )}
        </div>
      )}
    </Sub>
  );
}

const TOKEN_TEXT: Record<TokenStatus["kind"], string> = {
  keyring: "stored in the system's credential store",
  env: "from the KODARE_JIRA_TOKEN environment variable (not stored)",
  none: "not set",
  unavailable: "the credential store is not available",
  unconfirmed: "not used until the site is confirmed",
};

/** The host of a Jira site address as the backend keys tokens by it ("" when there is none). */
export function siteHost(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** Where an Atlassian account makes API tokens (the Jira section's set-up hint, WA-42). */
export const ATLASSIAN_TOKEN_URL = "https://id.atlassian.com/manage-profile/security/api-tokens";

/** Jira (REQ-SET-01, REQ-CRED-01..03, D-111): the project's site, e-mail and filter; the API token of that site,
 * write-only. A site only the project's file names is used once the user confirmed it here (J4): until then the token
 * field and Test connection are not offered. T-INV-42 (WA-42): the order of the first set-up is said, with a link to
 * the token page; the token row names the site's host; "Save token" waits for a saved site and is off while the Site
 * field has another one; a refused token stays in the field; a stored one is tested at once. */
function JiraSection({
  services,
  scope,
  projectId,
}: {
  services: SettingsViewServices;
  scope: WidgetScope;
  projectId: string;
}) {
  const blockedId = useId();
  const site = scope.settings?.jira.url ?? null;
  const host = siteHost(site);
  const tokens = services.jiraToken;
  const [status, setStatus] = useState<TokenStatus | null>(null);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useStatusNote<{ ok: boolean; text: string }>();
  // The Site field while it has unsaved edits (null: as saved). The token is kept for the saved site, so it is not
  // saved while the field names another one (T-INV-42, WA-42).
  const [siteDraft, setSiteDraft] = useState<string | null>(null);
  const siteEdited = siteDraft !== null && siteHost(siteDraft.trim() || null) !== host;
  // Asked again when the site changes: the token is kept per site.
  useEffect(() => {
    tokens
      ?.status(projectId)
      .then(setStatus, (e: unknown) =>
        setStatus({ kind: "unavailable", reason: toIpcError(e).message }),
      );
  }, [tokens, projectId, site]);
  const unconfirmed = status?.kind === "unconfirmed" ? status.host : null;
  const act = (run: () => Promise<TokenStatus>, done: string, after?: (s: TokenStatus) => void) => {
    setNote(null);
    run().then(
      (s) => {
        setStatus(s);
        setNote({ ok: true, text: done });
        after?.(s);
      },
      (e: unknown) => setNote({ ok: false, text: toIpcError(e).message }),
    );
  };
  // After a token is saved the connection is tested at once (WA-42): the note says whether Jira accepts it.
  const testAfterSave = () => {
    const jiraTest = services.jiraTest;
    if (!jiraTest) return;
    setNote({ ok: true, text: "Token saved. Testing the connection…" });
    jiraTest(projectId).then(
      (r) =>
        setNote(
          r.kind === "ok"
            ? { ok: true, text: `Token saved. Connected as ${visible(r.displayName)}.` }
            : r.kind === "notConfigured"
              ? { ok: false, text: `Token saved, but ${visible(notSetUpText(r))}.` }
              : r.kind === "unconfirmed"
                ? { ok: false, text: `Token saved. Confirm the site ${visible(r.host)} first.` }
                : { ok: false, text: `Token saved, but the connection test failed: ${r.message}.` },
        ),
      (e: unknown) =>
        setNote({
          ok: false,
          text: `Token saved, but the connection test failed: ${toIpcError(e).message}.`,
        }),
    );
  };
  const tokenBlocked =
    host === ""
      ? "Save the site first: the token is kept for the saved site."
      : siteEdited
        ? `Save the site first: the token is kept for the saved site (${host}).`
        : null;
  return (
    <div className="settings__widget-body">
      {/* A standing state of the project, so a settings row (TASK-000089), not a card. */}
      {tokens && unconfirmed !== null && (
        <div className="settings__row settings__row--attention" role="group" aria-label="Jira site">
          <span className="settings__label" role="alert">
            <span>
              Site from this project&apos;s file: <code>{visible(unconfirmed)}</code>
            </span>
            <span className="settings__hint">
              Not used until you confirm it: no connection, no token.
            </span>
          </span>
          <span className="settings__control">
            <DialogButton
              kind="success"
              onClick={() =>
                act(() => tokens.confirmSite(unconfirmed, projectId), "Site confirmed.")
              }
            >
              Confirm site
            </DialogButton>
          </span>
        </div>
      )}
      {tokens && (
        <p className="settings__note">
          First set-up: the site and your e-mail, Save, then an API token (made at{" "}
          {services.openUrl ? (
            <button
              type="button"
              className="settings__link"
              onClick={() =>
                void services.openUrl?.(ATLASSIAN_TOKEN_URL).catch((e: unknown) =>
                  setNote({
                    ok: false,
                    text: `Could not open ${ATLASSIAN_TOKEN_URL}: ${toIpcError(e).message}`,
                  }),
                )
              }
            >
              id.atlassian.com
            </button>
          ) : (
            "id.atlassian.com"
          )}
          ).
        </p>
      )}
      <JiraConnection
        services={services}
        scope={scope}
        projectId={projectId}
        unconfirmed={unconfirmed !== null}
        onSiteDraft={setSiteDraft}
      />
      <dl className="settings__values">
        {tokens && (
          <>
            <dt>API token</dt>
            <dd>
              {status === null
                ? "…"
                : status.kind === "unavailable"
                  ? `${TOKEN_TEXT.unavailable}: ${status.reason}`
                  : (status.kind === "keyring" || status.kind === "none") && host !== ""
                    ? `${TOKEN_TEXT[status.kind]} (for ${visible(host)})`
                    : TOKEN_TEXT[status.kind]}
            </dd>
          </>
        )}
      </dl>
      {tokens && unconfirmed === null && (
        <form
          className="settings__actions"
          onSubmit={(e) => {
            e.preventDefault();
            if (tokenBlocked !== null) return;
            const token = draft;
            // The field is cleared only when the token is stored: a refused one can be corrected (WA-42).
            act(
              () => tokens.set(token, host, projectId),
              "Token saved.",
              () => {
                setDraft("");
                testAfterSave();
              },
            );
          }}
        >
          <label>
            New API token{" "}
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={draft}
              aria-describedby={tokenBlocked !== null ? blockedId : undefined}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <button type="submit" disabled={draft.trim() === "" || tokenBlocked !== null}>
            Save token
          </button>
          <button
            type="button"
            disabled={status?.kind !== "keyring"}
            onClick={() => act(() => tokens.remove(projectId), "Token removed.")}
          >
            Remove token
          </button>
          {tokenBlocked !== null && (
            <span className="settings__status" id={blockedId}>
              {tokenBlocked}
            </span>
          )}
          {note && (
            <span
              className={`settings__status${note.ok ? "" : " settings__status--error"}`}
              role={note.ok ? "status" : "alert"}
            >
              {note.text}
            </span>
          )}
        </form>
      )}
      <Note
        about="the API token"
        more="The token is kept for the saved site in the system's credential store (KWallet or GNOME Keyring); projects on the same site share it. A saved token is tested at once."
      >
        Kept in the system&apos;s credential store, never shown again.
      </Note>
    </div>
  );
}

const CATEGORIES = ["To Do", "In Progress", "Done"] as const;

interface JiraForm {
  url: string;
  email: string;
  categories: string[];
  projects: string;
  minutes: string;
  /** The project's own JQL (TASK-000004); "" uses the built query. */
  jql: string;
}

/** The longest `jira.jql` the backend accepts (`JQL_MAX`). */
const JQL_MAX = 2000;

/** The query Kodare builds from the filters (`Client::jql` in jira.rs), shown as the JQL field's placeholder. */
export function builtJql(categories: readonly string[], projects: readonly string[]): string {
  const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  let jql = "assignee = currentUser()";
  if (categories.length > 0) jql += ` AND statusCategory in (${categories.map(quote).join(", ")})`;
  if (projects.length > 0) jql += ` AND project in (${projects.map(quote).join(", ")})`;
  return `${jql} ORDER BY updated DESC`;
}

/** The project's Jira connection and filter (AC-M11-10, D-111): site, e-mail, status categories, project keys,
 * interval; Save writes them in the project's file with the preserving write; "Test connection" asks Jira who the
 * account is. */
function JiraConnection({
  services,
  scope,
  projectId,
  unconfirmed = false,
  onSiteDraft,
}: {
  services: SettingsViewServices;
  scope: WidgetScope;
  projectId: string;
  /** The site waits for the user's confirmation (J4): no Test connection. */
  unconfirmed?: boolean;
  /** The Site field's text while the form has unsaved edits, null once saved (the token form waits, WA-42). */
  onSiteDraft?(url: string | null): void;
}) {
  const jira = scope.settings?.jira;
  const [form, setForm] = useState<JiraForm | null>(null);
  const [note, setNote] = useStatusNote<{ ok: boolean; text: string }>();
  const [testing, setTesting] = useState(false);
  const jiraTest = services.jiraTest;
  const current: JiraForm = form ?? {
    url: jira?.url ?? "",
    email: jira?.email ?? "",
    categories: jira?.statusCategories ?? ["To Do", "In Progress"],
    projects: (jira?.projects ?? []).join(", "),
    minutes: String(jira?.refreshMinutes ?? 5),
    jql: jira?.jql ?? "",
  };
  const ownJql = current.jql.trim() !== "";
  const set = (patch: Partial<JiraForm>) => {
    const next = { ...current, ...patch };
    setForm(next);
    setNote(null);
    onSiteDraft?.(next.url);
  };
  const save = async () => {
    const projects = current.projects
      .split(/[\s,]+/)
      .map((p) => p.trim().toUpperCase())
      .filter(Boolean);
    // The site and the project keys are shown with their effective values (possibly the global ones); they are
    // written only when the user changed them, so Save never copies a global site or keys into the project's files
    // (into the shared config.json, D-147).
    const url = current.url.trim() || null;
    const urlChanged = url !== (jira?.url?.trim() || null);
    const projectsChanged = projects.join(",") !== (jira?.projects ?? []).join(",");
    // The JQL: written when changed; emptied, it is removed (the built query again).
    const jql = current.jql.trim() || null;
    const jqlChanged = jql !== (jira?.jql?.trim() || null);
    const saved = await scope.save([
      ...(urlChanged ? [{ key: "jira.url" as const, value: url }] : []),
      { key: "jira.email", value: current.email.trim() || null },
      { key: "jira.refreshMinutes", value: Number(current.minutes) },
      { key: "jira.statusCategories", value: current.categories },
      ...(projectsChanged ? [{ key: "jira.projects" as const, value: projects }] : []),
      ...(jqlChanged ? [{ key: "jira.jql" as const, value: jql }] : []),
    ]);
    if (saved.kind === "failed") {
      setNote({ ok: false, text: saved.message });
      return;
    }
    setForm(null);
    onSiteDraft?.(null);
    setNote({ ok: true, text: "Saved." });
  };
  const test = () => {
    if (!jiraTest) return;
    setTesting(true);
    setNote(null);
    jiraTest(projectId)
      .then(
        (r) =>
          setNote(
            r.kind === "ok"
              ? { ok: true, text: `Connected as ${visible(r.displayName)}.` }
              : r.kind === "notConfigured"
                ? { ok: false, text: `Not set up: ${visible(notSetUpText(r))}.` }
                : r.kind === "unconfirmed"
                  ? { ok: false, text: `Confirm the site ${visible(r.host)} first.` }
                  : { ok: false, text: r.message },
          ),
        (e: unknown) => setNote({ ok: false, text: toIpcError(e).message }),
      )
      .finally(() => setTesting(false));
  };
  return (
    <form
      className="settings__form"
      aria-label="Jira connection"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <>
        <label>
          Site{" "}
          <input
            type="url"
            placeholder="https://your-site.atlassian.net"
            value={current.url}
            onChange={(e) => set({ url: e.target.value })}
          />
        </label>
        <label>
          E-mail{" "}
          <input
            type="email"
            value={current.email}
            onChange={(e) => set({ email: e.target.value })}
          />
        </label>
      </>
      <fieldset disabled={ownJql}>
        <legend>Status categories</legend>
        {CATEGORIES.map((c) => (
          <label key={c}>
            <input
              type="checkbox"
              checked={current.categories.includes(c)}
              onChange={(e) =>
                set({
                  categories: e.target.checked
                    ? CATEGORIES.filter((x) => x === c || current.categories.includes(x))
                    : current.categories.filter((x) => x !== c),
                })
              }
            />{" "}
            {c}
          </label>
        ))}
      </fieldset>
      <label>
        Projects (keys, none for all){" "}
        <input
          disabled={ownJql}
          value={current.projects}
          placeholder="ABC, DEF"
          onChange={(e) => set({ projects: e.target.value })}
        />
      </label>
      <label>
        Own search (JQL){" "}
        <textarea
          className="settings__jql"
          rows={2}
          maxLength={JQL_MAX}
          spellCheck={false}
          placeholder={builtJql(
            current.categories,
            current.projects
              .split(/[\s,]+/)
              .map((p) => p.trim().toUpperCase())
              .filter(Boolean),
          )}
          value={current.jql}
          // One line: Jira's JQL needs no line breaks, and the backend refuses them.
          onChange={(e) => set({ jql: e.target.value.replace(/[\r\n]+/g, " ") })}
        />
      </label>
      {ownJql ? (
        <p className="settings__note">
          Used instead of the status categories and project keys above; empty it to use them again.
        </p>
      ) : (
        <Note
          about="Own search (JQL)"
          more="A Jira search for this project only — the current sprint, a team's issues, a saved filter (filter = 10001) — listed instead of the issues assigned to you. It can only search; newest first unless it has its own ORDER BY."
        >
          Optional: a Jira search instead of the issues assigned to you.
        </Note>
      )}
      <label>
        Refresh every (minutes){" "}
        <input
          type="number"
          min={1}
          max={1440}
          value={current.minutes}
          onChange={(e) => set({ minutes: e.target.value })}
        />
      </label>
      <div className="settings__actions">
        <button type="submit" disabled={form === null}>
          Save
        </button>
        {jiraTest && (
          <button type="button" disabled={testing || form !== null || unconfirmed} onClick={test}>
            {testing ? "Testing…" : "Test connection"}
          </button>
        )}
        {note && (
          <span
            className={`settings__status${note.ok ? "" : " settings__status--error"}`}
            role={note.ok ? "status" : "alert"}
          >
            {note.text}
          </span>
        )}
      </div>
    </form>
  );
}

/** Claude usage (REQ-USE-02, AC-M13-03): opt-in. The change to Claude Code's settings is shown before it is made;
 * Install and Remove write only `statusLine`, and only if the file is still the one shown. */
export function UsageSection({ usage }: { usage: NonNullable<SettingsViewServices["usage"]> }) {
  const [state, setState] = useState<StatuslineStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const load = useCallback(() => {
    usage.status().then(
      (s) => (setState(s), setError(null)),
      (e: unknown) => setError(toIpcError(e).message),
    );
  }, [usage]);
  useEffect(load, [load]);
  const run = (act: (version: string | null) => Promise<StatuslineStatus>) => {
    if (!state) return;
    setBusy(true);
    act(state.version)
      .then(
        (s) => (setState(s), setError(null), setPreview(false)),
        (e: unknown) => {
          setError(toIpcError(e).message);
          // The state as it is now (the refusal stays said).
          usage.status().then(setState, () => undefined);
        },
      )
      .finally(() => setBusy(false));
  };
  return (
    <Sub
      id="settings-usage"
      title="Claude usage"
      more={
        "Kodare reads the usage from the data Claude Code gives its statusline: Kodare's command is put in " +
        "Claude Code's settings and runs your own statusline command (if any) unchanged."
      }
    >
      <p className="settings__note">Your 5-hour and 7-day usage in the statusbar.</p>
      {state === null && error === null && <p className="settings__note">…</p>}
      {state && (
        <dl className="settings__values">
          <dt>Claude Code settings</dt>
          <dd>{visible(state.path)}</dd>
          <dt>Status</dt>
          <dd>
            {state.installed
              ? "installed"
              : state.otherPath
                ? "installed for another Kodare path — Repair points it at this Kodare"
                : "not installed"}
          </dd>
        </dl>
      )}
      {state?.note && (
        <p className="settings__status settings__status--error" role="alert">
          {visible(state.note)}
        </p>
      )}
      {state?.problem && (
        <p className="settings__status settings__status--error" role="alert">
          {visible(state.problem)}
        </p>
      )}
      {state && !state.problem && (
        <div className="settings__actions">
          {(state.installed || state.otherPath) && !preview && (
            <button type="button" disabled={busy} onClick={() => run(usage.uninstall)}>
              Remove
            </button>
          )}
          {state.installed ? null : preview ? (
            <>
              <button type="button" disabled={busy} onClick={() => run(usage.install)}>
                {state.otherPath ? "Repair" : "Install"}
              </button>
              <button type="button" disabled={busy} onClick={() => setPreview(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" onClick={() => (load(), setPreview(true))}>
              Show the change…
            </button>
          )}
        </div>
      )}
      {state && !state.problem && (state.installed || state.otherPath) && !preview && (
        <div className="settings__preview" aria-label="What Remove puts back">
          {state.recordMissing ? (
            <p className="settings__status settings__status--error" role="alert">
              Kodare has no record of the statusline you had before; Remove can only delete{" "}
              <code>statusLine</code>.
            </p>
          ) : (
            <>
              <p className="settings__note">
                Remove puts back as <code>statusLine</code>:
              </p>
              <pre>
                {state.restores === null
                  ? "(not set: the key is removed)"
                  : visible(state.restores)}
              </pre>
            </>
          )}
        </div>
      )}
      {state && preview && !state.installed && (
        <div className="settings__preview" aria-label="The change to Claude Code's settings">
          <p className="settings__note">
            <code>statusLine</code> now:
          </p>
          <pre>{state.current === null ? "(not set)" : visible(state.current)}</pre>
          <p className="settings__note">
            <code>statusLine</code> after {state.otherPath ? "Repair" : "Install"}
            {state.otherPath ? "" : " (Remove puts the value above back)"}:
          </p>
          <pre>{visible(state.proposed)}</pre>
          <p className="settings__note">
            Only <code>statusLine</code> changes; the rest of the file is kept as it is.
            {state.backupDir !== null && (
              <>
                {" "}
                Before every change a copy of the whole file is kept in{" "}
                <code>{visible(state.backupDir)}</code>, to restore it from.
              </>
            )}
          </p>
        </div>
      )}
      {error !== null && (
        <p className="settings__status settings__status--error" role="alert">
          {visible(error)}
        </p>
      )}
    </Sub>
  );
}
