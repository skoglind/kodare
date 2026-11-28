// The Settings view (REQ-SET-01, REQ-WS-04, AC-M9-16; F14-13): the "Settings" tab in Documents. Two tabs (D-110,
// D-111): Project — the widgets of that project (a subgroup per widget with its show checkbox, ↑ / ↓ for the
// Workspace order, and that widget's own settings: Jira's site, filter and token, the Agents limits, GitHub's) and
// This project (its trust, its AI workspace with state and actions (T-M5-08), its KODARE.md, D-107), all in its `.kodare/settings.json`; Global — General
// (terminals, files, the AI workspace default (F-M5-10), shortcuts) and Claude Code. Every key Kodare may write is here and saved as it changes, with the
// preserving write (T-M9-01) against the file as it was read; a file changed on disk meanwhile is refused and said so
// (AC-M9-03). The Jira connection is saved with its own button (it is tested together). Keys that run programs stay
// hand-edited (D-077).
import { DecisionAutoSection } from "./DecisionAutoSection";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  createAutosave,
  GeneralSettings,
  ShortcutSettings,
  Sub,
  type GeneralPart,
  type SaveState,
} from "./GeneralSettings";
import {
  AgentsChoices,
  KodareMdEditor,
  ProjectGithubSettings,
  ProjectTrustControl,
  type ProjectSettingsServices,
} from "./ProjectSettings";
import { ProjectSearchSettings } from "./ProjectSearchSettings";
import { useWidgetScope, type WidgetScope } from "./widgetScope";
import { AiWorkspaceSection } from "./AiWorkspaceSection";
import { SharedConfigSection } from "./SharedConfigSection";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { useStore } from "zustand";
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
import { TAB_WIDGETS } from "../../widgets/registry";
import { DEFAULT_WIDGETS, type GlobalSettingsStore } from "../../state/settingsStore";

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
  /** The project's own settings (D-103); without it the view shows the global settings only. */
  project?: ProjectSettingsServices;
  /** Claude usage: the statusline hook in `~/.claude/settings.json` (T-M13-02). */
  usage?: {
    status(): Promise<StatuslineStatus>;
    install(version: string | null): Promise<StatuslineStatus>;
    uninstall(version: string | null): Promise<StatuslineStatus>;
  };
}

export const WIDGET_TITLES: Record<WidgetId, string> = {
  decisions: "Decisions",
  jira: "Jira",
  github: "GitHub",
  git: "Git",
  agents: "Agents",
  claude: "Claude",
  activity: "Activity",
  changelog: "Changelog",
};

export function SettingsView({
  services,
  projectId,
}: {
  services: SettingsViewServices;
  /** The project whose Documents show this tab (its own settings, D-103). */
  projectId?: string;
}) {
  const project = services.project && projectId !== undefined ? services.project : undefined;
  // Two tabs (D-110): Project (this project's own choices) and Global (everything shared, and the widgets' defaults).
  const [tab, setTab] = useState<"project" | "global">(project ? "project" : "global");
  const shown = project ? tab : "global";
  const projectScope = useWidgetScope(services, projectId);
  const save = useMemo(() => createAutosave(services), [services]);
  const [state, setState] = useState<SaveState>({ kind: "idle" });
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
    <div className="settings">
      <h2 className="settings__title">Settings</h2>
      {project && projectId !== undefined && (
        <div className="settings__tabs" role="tablist" aria-label="Settings">
          {tabButton("project", `Project: ${visible(project.name(projectId))}`)}
          {tabButton("global", "Global")}
        </div>
      )}
      <p
        className={`settings__status settings__saved${state.kind === "failed" ? " settings__status--error" : ""}`}
        role={state.kind === "failed" ? "alert" : "status"}
      >
        {state.kind === "saving"
          ? "Saving…"
          : state.kind === "saved"
            ? "Saved."
            : state.kind === "failed"
              ? state.message
              : ""}
      </p>
      <div
        id="settings-tabpanel"
        role={project ? "tabpanel" : undefined}
        aria-labelledby={project ? `settings-tab-${shown}` : undefined}
      >
        {shown === "global" ? (
          <>
            <p className="settings__note">
              For every project. The widgets (which ones, their order, Jira, GitHub, Agents) and a
              project's own AI workspace folder are set per project
              {project ? ", in its Project tab" : ": open Settings in a project"}.
            </p>
            <Group id="settings-group-general" title="General">
              {general("terminal")}
              {general("files")}
              {general("aiWorkspace")}
              <ShortcutSettings services={services} save={save} onState={setState} />
            </Group>
            <Group id="settings-group-claude" title="Claude Code">
              {general("claude")}
              <ClaudeSection services={services} />
              <Sub id="settings-agents-refresh" title="Agents widget refresh">
                {general("agents")}
              </Sub>
              {services.usage && <UsageSection usage={services.usage} />}
            </Group>
          </>
        ) : (
          project &&
          projectId !== undefined && (
            <>
              <p className="settings__note">
                For {visible(project.name(projectId))} only: shared settings in its{" "}
                <code>.kodare/config.json</code> (committed with the project), the rest in its{" "}
                <code>.kodare/settings.json</code> (this machine). See Shared with the project
                below.
              </p>
              <WidgetsGroup
                scope={projectScope}
                onState={setState}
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
              <Group id="settings-group-project" title="This project">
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
                <ProjectSearchSettings projectId={projectId} services={project} />
                <SharedConfigSection projectId={projectId} services={project} />
                {project.kodareMd && (
                  <Sub id="settings-kodare-md" title="KODARE.md">
                    <p className="settings__note">
                      Instructions for AI agents working in this project, in its root folder.
                    </p>
                    <KodareMdEditor projectId={projectId} drafts={project.kodareMd} />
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
}: {
  scope: WidgetScope;
  onState(s: SaveState): void;
  own(id: WidgetId): ReactNode;
}) {
  const widgets = scope.settings?.workspace.widgets ?? DEFAULT_WIDGETS;
  const put = (next: readonly WidgetSetting[]) => {
    onState({ kind: "saving" });
    void scope.save([{ key: "workspace.widgets", value: next }]).then(onState);
  };
  // Order matters only in the Workspace tab: the widgets with a tab of their own are only turned on or off (source 15,
  // D-099). Moving swaps a widget with its Workspace neighbour; the others keep their places in the list.
  const inWorkspace = widgets.filter((w) => !TAB_WIDGETS.includes(w.id));
  const inTabs = widgets.filter((w) => TAB_WIDGETS.includes(w.id));
  const move = (k: number, by: -1 | 1) => {
    const a = inWorkspace[k];
    const b = inWorkspace[k + by];
    if (!a || !b) return;
    put(widgets.map((w) => (w.id === a.id ? b : w.id === b.id ? a : w)));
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
          <p className="settings__note">In tabs of their own, beside Files and Workspace:</p>
          <ul className="settings__widgets" aria-label="Widgets in tabs of their own">
            {inTabs.map((w) => widget(w, null))}
          </ul>
        </>
      )}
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

/** Claude Code CLI (AC-M10-01): where it is, its version, and "Test" (`claude agents --json`). */
function ClaudeSection({ services }: { services: SettingsViewServices }) {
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

/** Jira (REQ-SET-01, REQ-CRED-01..03, D-111): the project's site, e-mail and filter; the API token of that site,
 * write-only. A site only the project's file names is used once the user confirmed it here (J4): until then the token
 * field and Test connection are not offered. */
function JiraSection({
  services,
  scope,
  projectId,
}: {
  services: SettingsViewServices;
  scope: WidgetScope;
  projectId: string;
}) {
  const site = scope.settings?.jira.url ?? null;
  const tokens = services.jiraToken;
  const [status, setStatus] = useState<TokenStatus | null>(null);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  // Asked again when the site changes: the token is kept per site.
  useEffect(() => {
    tokens
      ?.status(projectId)
      .then(setStatus, (e: unknown) =>
        setStatus({ kind: "unavailable", reason: toIpcError(e).message }),
      );
  }, [tokens, projectId, site]);
  const unconfirmed = status?.kind === "unconfirmed" ? status.host : null;
  const act = (run: () => Promise<TokenStatus>, done: string) => {
    setNote(null);
    run().then(
      (s) => {
        setStatus(s);
        setNote({ ok: true, text: done });
      },
      (e: unknown) => setNote({ ok: false, text: toIpcError(e).message }),
    );
  };
  return (
    <div className="settings__widget-body">
      {tokens && unconfirmed !== null && (
        <DialogCard
          tone="warning"
          className="settings__confirm"
          title="Use this Jira site?"
          actions={
            <DialogButton
              kind="success"
              onClick={() =>
                act(() => tokens.confirmSite(unconfirmed, projectId), "Site confirmed.")
              }
            >
              Confirm site
            </DialogButton>
          }
        >
          <p role="alert">
            Site from this project's file: <strong>{visible(unconfirmed)}</strong>. Kodare does not
            connect to it or keep a token for it until you confirm it.
          </p>
        </DialogCard>
      )}
      <JiraConnection
        services={services}
        scope={scope}
        projectId={projectId}
        unconfirmed={unconfirmed !== null}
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
            const token = draft;
            setDraft("");
            act(() => tokens.set(token, siteHost(site), projectId), "Token saved.");
          }}
        >
          <label>
            New API token{" "}
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <button type="submit" disabled={draft.trim() === ""}>
            Save token
          </button>
          <button
            type="button"
            disabled={status?.kind !== "keyring"}
            onClick={() => act(() => tokens.remove(projectId), "Token removed.")}
          >
            Remove token
          </button>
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
      <p className="settings__note">
        The token is kept for the site above in the system's credential store (KWallet or GNOME
        Keyring) and is never shown again; projects on the same site share it.
      </p>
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
}

/** The project's Jira connection and filter (AC-M11-10, D-111): site, e-mail, status categories, project keys,
 * interval; Save writes them in the project's file with the preserving write; "Test connection" asks Jira who the
 * account is. */
function JiraConnection({
  services,
  scope,
  projectId,
  unconfirmed = false,
}: {
  services: SettingsViewServices;
  scope: WidgetScope;
  projectId: string;
  /** The site waits for the user's confirmation (J4): no Test connection. */
  unconfirmed?: boolean;
}) {
  const jira = scope.settings?.jira;
  const [form, setForm] = useState<JiraForm | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const jiraTest = services.jiraTest;
  const current: JiraForm = form ?? {
    url: jira?.url ?? "",
    email: jira?.email ?? "",
    categories: jira?.statusCategories ?? ["To Do", "In Progress"],
    projects: (jira?.projects ?? []).join(", "),
    minutes: String(jira?.refreshMinutes ?? 5),
  };
  const set = (patch: Partial<JiraForm>) => {
    setForm({ ...current, ...patch });
    setNote(null);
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
    const saved = await scope.save([
      ...(urlChanged ? [{ key: "jira.url" as const, value: url }] : []),
      { key: "jira.email", value: current.email.trim() || null },
      { key: "jira.refreshMinutes", value: Number(current.minutes) },
      { key: "jira.statusCategories", value: current.categories },
      ...(projectsChanged ? [{ key: "jira.projects" as const, value: projects }] : []),
    ]);
    if (saved.kind === "failed") {
      setNote({ ok: false, text: saved.message });
      return;
    }
    setForm(null);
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
                ? { ok: false, text: `Not configured: ${r.missing.join(", ")}.` }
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
      <fieldset>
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
          value={current.projects}
          placeholder="ABC, DEF"
          onChange={(e) => set({ projects: e.target.value })}
        />
      </label>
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
function UsageSection({ usage }: { usage: NonNullable<SettingsViewServices["usage"]> }) {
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
    <Sub id="settings-usage" title="Claude usage">
      <p className="settings__note">
        Kodare can show your 5-hour and 7-day usage in the statusbar. It reads them from the data
        Claude Code gives its statusline: Kodare's command is put in Claude Code's settings and runs
        your own statusline command (if any) unchanged.
      </p>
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
