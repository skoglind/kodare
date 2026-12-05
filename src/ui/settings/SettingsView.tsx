// The Settings view (REQ-SET-01, REQ-WS-04, AC-M9-16; F14-13): the "Settings" tab in Documents. Two tabs (D-110,
// D-111), each in the order of TASK-000112 (DEC-000051): Project — Kodare in this project (TASK-000111), Trust, Files
// and search, Editor (the project's indentation, TASK-000103), the widgets' own settings (which widgets show and their order are chosen in the Workspace itself,
// TASK-000109) and Advanced (where each value comes from, the settings files); Global — Appearance (fonts included),
// Terminal, Editor and documents, Files, Claude Code (with Claude usage), Decisions and tasks, Updates, Keyboard
// shortcuts and Advanced (safe rendering, the Claude Code CLI, the initialization prompt, the settings file). Advanced
// is collapsed until opened, and stays as left per project (project.json); a link to a section inside it opens it.
// The setup guide is a link in the header. Every key Kodare may write is here — but the few left to the file by hand
// (DEC-000040, DEC-000051) — and saved as it changes, with the preserving write (T-M9-01) against the file as it was
// read; a file changed on disk meanwhile is refused and said so (AC-M9-03). The Jira connection is saved with its own
// button (it is tested together). Keys that run programs stay hand-edited (D-077).
import { DecisionAutoSection } from "./DecisionAutoSection";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  createAutosave,
  GeneralSettings,
  Row,
  SaveStatusContext,
  ShortcutSettings,
  Sub,
  type GeneralPart,
  type OnState,
  type SaveStatus,
} from "./GeneralSettings";
import { SettingsFilesSection, type SettingsFilesServices } from "./SettingsFilesSection";
import { InitPromptSection, type InitPromptServices } from "./InitPromptSection";
import {
  AgentsChoices,
  ProjectGithubSettings,
  ProjectTrustControl,
  type ProjectSettingsServices,
} from "./ProjectSettings";
import { ProjectSearchSettings } from "./ProjectSearchSettings";
import { ProjectExcludeSettings } from "./ProjectExcludeSettings";
import { ProjectIndentSettings } from "./ProjectIndentSettings";
import { useWidgetScope } from "./widgetScope";
import { KodareCard } from "./KodareCard";
import { SharedConfigSection } from "./SharedConfigSection";
import { JiraSection } from "./JiraSection";
import { middleEllipsis, PathText } from "./PathText";
import { useStore } from "zustand";
import {
  clearSettingsSectionRequest,
  clearSettingsTabRequest,
  requestSettingsTab,
  settingsTabRequest,
  type SettingsTab,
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
} from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { TESTED_CLAUDE_CODE } from "../../widgets/claude/claudeCompat";
import { WIDGETS_WITH_SETTINGS } from "../../widgets/registry";
import type { GlobalSettingsStore } from "../../state/settingsStore";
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
  /** Which tabs' Advanced group is open, kept per project in its project.json (TASK-000112); without it (no project
   * open, a test) the view remembers it while Kodare runs. */
  advanced?: {
    open(projectId: string): readonly SettingsTab[];
    set(projectId: string, tab: SettingsTab, open: boolean): void;
  };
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

/** The Advanced groups open where no project keeps them (the Global settings with no folder open, a test). */
let unkeptAdvanced: readonly SettingsTab[] = [];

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
  // Two tabs (D-110): Project (this project's own choices) and Global (everything shared).
  const [tab, setTab] = useState<SettingsTab>(project ? "project" : "global");
  const shown = project ? tab : "global";
  // Advanced, per tab (TASK-000112): collapsed until opened; kept in the project's project.json when there is one.
  const kept = projectId !== undefined ? services.advanced : undefined;
  const [advanced, setAdvancedNow] = useState<readonly SettingsTab[]>(() =>
    kept && projectId !== undefined ? kept.open(projectId) : unkeptAdvanced,
  );
  const setAdvanced = useCallback(
    (which: SettingsTab, open: boolean) => {
      setAdvancedNow((now) => {
        const next = open
          ? [...now.filter((t) => t !== which), which]
          : now.filter((t) => t !== which);
        if (!kept) unkeptAdvanced = next;
        return next;
      });
      if (kept && projectId !== undefined) kept.set(projectId, which, open);
    },
    [kept, projectId],
  );
  // A close question's "Show" asks for a tab (T-INV-05, RV-03 rest).
  const wanted = useStore(settingsTabRequest, (s) =>
    projectId !== undefined ? s.want[projectId] : undefined,
  );
  useEffect(() => {
    if (wanted === undefined || projectId === undefined) return;
    setTab(wanted);
    clearSettingsTabRequest(projectId);
  }, [wanted, projectId]);
  // A section asked for (the statusbar's usage field → Claude usage, T-INV-51; a widget's ⋯ › Settings for this
  // widget): scrolled to once its tab shows; one inside a closed Advanced opens it first (TASK-000112). A section the
  // tab does not have (no usage services) is given up.
  const root = useRef<HTMLDivElement>(null);
  const section = useStore(settingsTabRequest, (s) =>
    projectId !== undefined ? s.section[projectId] : undefined,
  );
  useEffect(() => {
    if (section === undefined || projectId === undefined) return;
    if (wanted !== undefined || shown !== section.tab) return;
    const heading = root.current?.querySelector<HTMLElement>(`[id="${section.id}"]`);
    if (heading?.closest("[data-settings-advanced]") && !advanced.includes(shown)) {
      setAdvanced(shown, true);
      return;
    }
    if (heading) {
      (heading.closest("section") ?? heading).scrollIntoView?.({ block: "start" });
      if (section.focus) {
        heading.tabIndex = -1;
        heading.focus();
      }
    }
    clearSettingsSectionRequest(projectId);
  }, [section, projectId, shown, wanted, advanced, setAdvanced]);
  const projectScope = useWidgetScope(services, projectId);
  // The global exclude patterns, shown beside a project's own (SET-07).
  const globalExclude = useStore(
    services.store,
    (s) => s.settings?.explorer.exclude ?? NO_PATTERNS,
  );
  // The global indentation: the default a project's own falls back to (TASK-000103).
  const globalIndentWith = useStore(
    services.store,
    (s) => s.settings?.documents?.indentWith ?? "auto",
  );
  const globalTabWidth = useStore(services.store, (s) => s.settings?.documents?.tabWidth ?? 4);
  const save = useMemo(() => createAutosave(services), [services]);
  const general = (part: GeneralPart, extra?: ReactNode) => (
    <GeneralSettings services={services} save={save} onState={setState} part={part} extra={extra} />
  );
  const tabButton = (id: SettingsTab, label: string) => (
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
      <div className="settings__head">
        {project && projectId !== undefined && (
          <div className="settings__tabs" role="tablist" aria-label="Settings">
            {tabButton("project", `Project: ${visible(project.name(projectId))}`)}
            {tabButton("global", "Global")}
          </div>
        )}
        {/* TASK-000087, TASK-000112: the setup guide again, over the global settings; a link, not a setting. */}
        <button
          type="button"
          className="settings__guide-link"
          title="The global settings and the widgets, step by step"
          onClick={requestGuide}
        >
          Setup guide…
        </button>
      </div>
      <div
        id="settings-tabpanel"
        data-settings-tab={shown}
        role={project ? "tabpanel" : undefined}
        aria-labelledby={project ? `settings-tab-${shown}` : undefined}
      >
        {shown === "global" ? (
          <>
            {general("appearance")}
            {general("terminal")}
            {general("documents")}
            {general("explorer")}
            {general("claude", services.usage && <UsageSection usage={services.usage} nested />)}
            {general("decisions")}
            {general("updates")}
            <ShortcutSettings services={services} save={save} onState={setState} />
            <Advanced
              tab="global"
              open={advanced.includes("global")}
              onToggle={(open) => setAdvanced("global", open)}
              about="Safe rendering, the Claude Code CLI, the initialization prompt, the settings file"
            >
              {general("rendering")}
              <ClaudeSection services={services} />
              {services.initPrompt && <InitPromptSection prompt={services.initPrompt} />}
              {services.files && <SettingsFilesSection files={services.files} />}
            </Advanced>
          </>
        ) : (
          project &&
          projectId !== undefined && (
            <>
              {/* TASK-000111: the AI workspace, KODARE.md, CLAUDE.md, the initialization and sharing in Git as one
                  card of steps. */}
              <KodareCard
                projectId={projectId}
                services={project}
                settings={projectScope.settings}
              />
              {project.trust && (
                <Sub id="settings-project-trust" title="Trust">
                  <ProjectTrustControl projectId={projectId} trust={project.trust} />
                </Sub>
              )}
              {/* DEC-000040 `files_search`: both decide what search and the Files tab show; the global patterns
                  beside the project's own (DEC-000051). */}
              <Sub id="settings-project-files-search" title="Files and search">
                <ProjectSearchSettings projectId={projectId} services={project} />
                <GlobalPatterns
                  patterns={globalExclude}
                  onChange={() =>
                    requestSettingsTab(projectId, "global", { id: "settings-explorer" })
                  }
                />
                <ProjectExcludeSettings
                  projectId={projectId}
                  services={project}
                  global={globalExclude}
                  onState={setState}
                />
              </Sub>
              {/* TASK-000103 (DEC-000049): the project's indentation over the global one ("Default: …"); a card
                  "Editor" once the project's files are read. */}
              <ProjectIndentSettings
                projectId={projectId}
                services={project}
                global={{ indentWith: globalIndentWith, tabWidth: globalTabWidth }}
                onState={setState}
              />
              <WidgetsGroup
                own={(id) =>
                  id === "jira" ? (
                    <JiraSection services={services} scope={projectScope} projectId={projectId} />
                  ) : id === "agents" ? (
                    <AgentsChoices scope={projectScope} onState={setState} />
                  ) : id === "github" ? (
                    <ProjectGithubSettings projectId={projectId} services={project} />
                  ) : id === "decisions" && project.decisionAuto ? (
                    <DecisionAutoSection projectId={projectId} auto={project.decisionAuto} />
                  ) : null
                }
              />
              <ProjectAdvanced
                projectId={projectId}
                project={project}
                open={advanced.includes("project")}
                onToggle={(open) => setAdvanced("project", open)}
              >
                <SharedConfigSection projectId={projectId} services={project} />
                {services.files && (
                  <SettingsFilesSection files={services.files} projectId={projectId} />
                )}
              </ProjectAdvanced>
            </>
          )
        )}
      </div>
    </div>
  );
}

/** The Project tab's Advanced: shareable values only this machine has (the offer to move them to config.json) are said
 * on its heading too, so a closed group does not hide them. */
function ProjectAdvanced({
  projectId,
  project,
  open,
  onToggle,
  children,
}: {
  projectId: string;
  project: ProjectSettingsServices;
  open: boolean;
  onToggle(open: boolean): void;
  children: ReactNode;
}) {
  const movable = useStore(
    project.store,
    (s) => s.byProject[projectId]?.shared?.movable.length ?? 0,
  );
  const attention = movable > 0 && project.share !== undefined;
  return (
    <Advanced
      tab="project"
      open={open}
      onToggle={onToggle}
      about={
        attention
          ? "Some settings are on this machine only: open to share them"
          : "Where each value comes from, the settings files"
      }
      attention={attention}
    >
      {children}
    </Advanced>
  );
}

/**
 * Settings › Project › Files and search: the patterns excluded in every project (Global › Files), read-only beside
 * the project's own (DEC-000051), with the way to change them.
 */
function GlobalPatterns({ patterns, onChange }: { patterns: readonly string[]; onChange(): void }) {
  return (
    <Row label="Excluded in every project" hint="Global › Files">
      <span className="settings__patterns" aria-label="Excluded in every project">
        {patterns.length === 0 ? (
          <span className="settings__hint">none</span>
        ) : (
          patterns.map((p) => <code key={p}>{visible(p)}</code>)
        )}
      </span>
      <button type="button" onClick={onChange}>
        Change…
      </button>
    </Row>
  );
}

/**
 * A tab's Advanced group (TASK-000112, DEC-000051): what one seldom needs — troubleshooting, diagnostics, files —
 * collapsed until opened; its content stays in the page (hidden), so a link to a section inside it finds it and opens
 * the group. `about` says what is inside while it is closed; `attention` marks something there that asks for a look.
 */
function Advanced({
  tab,
  open,
  onToggle,
  about,
  attention = false,
  children,
}: {
  tab: SettingsTab;
  open: boolean;
  onToggle(open: boolean): void;
  about: string;
  attention?: boolean;
  children: ReactNode;
}) {
  const id = `settings-advanced-${tab}`;
  return (
    <section
      className="settings__section settings__group settings__advanced"
      aria-labelledby={id}
      data-settings-advanced={tab}
    >
      <h3 id={id} className="settings__advanced-head">
        <button
          type="button"
          className="settings__advanced-toggle"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => onToggle(!open)}
        >
          Advanced
        </button>
      </h3>
      {!open && (
        <p
          className={`settings__note${attention ? " settings__advanced-attention" : ""}`}
          role={attention ? "status" : undefined}
        >
          {about}
        </p>
      )}
      <div id={`${id}-body`} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

/**
 * The Widgets group: the settings of the widgets that have their own (TASK-000109, DEC-000051). Which widgets show,
 * their order and the tabs are chosen in the Workspace (+ Add widget, ⋯ › Move / Remove, the tab row's ⌄); each
 * subgroup's heading id is where ⋯ › Settings for this widget lands.
 */
function WidgetsGroup({ own }: { own(id: WidgetId): ReactNode }) {
  return (
    <Group id="settings-widgets" title="Widgets">
      <p className="settings__note">
        Add, remove and move widgets in the Workspace; the ⌄ at the end of its tab row chooses the
        tabs.
      </p>
      <ul className="settings__widgets" aria-label="Widget settings">
        {WIDGETS_WITH_SETTINGS.map((id) => {
          const body = own(id);
          if (body === null) return null;
          const titleId = `settings-widget-${id}`;
          return (
            <li key={id} className="settings__widget">
              <section aria-labelledby={titleId}>
                <div className="settings__widget-head">
                  <h4 id={titleId} className="settings__subtitle">
                    {WIDGET_TITLES[id]}
                  </h4>
                </div>
                {body}
              </section>
            </li>
          );
        })}
      </ul>
    </Group>
  );
}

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
 * Claude Code CLI (AC-M10-01): where it is (shortened in the middle, with Copy; TASK-000112), its version, the version
 * Kodare was tested with (T-INV-31b), and "Test" (`claude agents --json`). In Settings › Global › Advanced.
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
          {!cli ? (
            (settings?.claude.path ?? "found on PATH or in ~/.local/bin")
          ) : infoError !== null ? (
            `N/A (${infoError})`
          ) : !d ? (
            "…"
          ) : d.kind === "found" ? (
            <>
              <PathText path={d.path} name="Claude Code" copy={services.files?.copy} />{" "}
              <span className="settings__hint">{SOURCES[d.source]}</span>
            </>
          ) : d.configured !== null ? (
            <span title={visible(d.configured)}>
              {`not found: ${middleEllipsis(visible(d.configured))} is not an executable file`}
            </span>
          ) : (
            "not found (not on PATH, not in ~/.local/bin)"
          )}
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

/** Claude usage (REQ-USE-02, AC-M13-03): opt-in. The change to Claude Code's settings is shown before it is made;
 * Install and Remove write only `statusLine`, and only if the file is still the one shown. `nested`: a part of
 * Settings › Global › Claude Code (TASK-000112). */
export function UsageSection({
  usage,
  nested = false,
}: {
  usage: NonNullable<SettingsViewServices["usage"]>;
  nested?: boolean;
}) {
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
      nested={nested}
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
          <dd>
            <PathText path={state.path} name="Claude Code settings" />
          </dd>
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
