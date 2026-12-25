// Every key Kodare may write is here, but the few left to the file by hand; keys that run programs
// stay hand-edited. The Jira connection is saved with its own button: it is tested together.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { oneOf } from "../../state/keptView";
import { Button } from "../common/Button";
import { TabList } from "../common/TabList";
import { useKept } from "../useKept";
import { GeneralSettings, ShortcutSettings, type GeneralPart } from "./GeneralSettings";
import { createAutosave, SaveStatusContext, Sub, type OnState, type SaveStatus } from "./fields";
import type { SettingsViewServices } from "./services";
import { ProjectTrustControl } from "./ProjectSettings";
import { ProjectExcludeSettings } from "./ProjectExcludeSettings";
import { useWidgetScope } from "./widgetScope";
import { KodareCard } from "./KodareCard";
import { JiraSection } from "../../features/jira";
import { PathText } from "./PathText";
import { useStore } from "zustand";
import {
  clearSettingsSectionRequest,
  clearSettingsTabRequest,
  settingsTabRequest,
  type SettingsTab,
} from "./fieldDrafts";
import { toIpcError } from "../../ipc/errors";
import type { StatuslineStatus, WidgetId } from "../../ipc/types";
import { visible } from "../../text/visible";
import { WIDGETS_WITH_SETTINGS, WIDGET_INFO } from "../../widgets/registry";
import { GlobalKeepGoing } from "./KeepGoingSection";
import { GlobalPause } from "./PauseSection";
import { GlobalAgent, ProjectAgent } from "./AgentSection";
import { ProjectOnClose } from "./OnCloseSection";
import { TerminalServiceSection } from "./TerminalServiceSection";
import { GlobalTaskRules, ProjectTaskRules } from "../../features/tasks";
import { ErrorLine, Loading } from "../common/loadStates";
import { BlockPreview } from "../integration/BlockPreview";

const TABS: readonly SettingsTab[] = ["project", "global"];
const isTab = oneOf<SettingsTab>(...TABS);

/** The Advanced groups open where no project keeps them. */
let unkeptAdvanced: readonly SettingsTab[] = [];

export function SettingsView(props: {
  services: SettingsViewServices;
  /** The project whose Documents show this tab. */
  projectId?: string;
}) {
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
  // This project's own choices, or everything shared.
  const [tab, setTab] = useKept<SettingsTab>(
    projectId ?? "",
    "settings.tab",
    isTab,
    project ? "project" : "global",
  );
  const shown = project ? tab : "global";
  // Kept in the project's project.json when there is one.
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
  // A close question's "Show" asks for a tab.
  const wanted = useStore(settingsTabRequest, (s) =>
    projectId !== undefined ? s.want[projectId] : undefined,
  );
  useEffect(() => {
    if (wanted === undefined || projectId === undefined) return;
    setTab(wanted);
    clearSettingsTabRequest(projectId);
  }, [wanted, projectId, setTab]);
  // Scrolled to once its tab shows; one inside a closed Advanced opens it first. A section the tab
  // does not have is given up.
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
      const place = heading.closest("section") ?? heading;
      place.scrollIntoView({ block: "start" });
      // Near the end of the page it cannot come to the top: it is pointed out for a moment.
      place.classList.remove("settings__asked");
      void place.offsetWidth;
      place.classList.add("settings__asked");
      if (section.focus) {
        heading.tabIndex = -1;
        heading.focus();
      }
    }
    clearSettingsSectionRequest(projectId);
  }, [section, projectId, shown, wanted, advanced, setAdvanced]);
  const projectScope = useWidgetScope(services, projectId);
  const save = useMemo(() => createAutosave(services), [services]);
  const pauseAfter = useStore(services.store, (s) => s.settings?.claude?.pauseAfterMinutes);
  const keepGoing = useStore(services.store, (s) => s.settings?.claude?.keepGoingAfterMinutes);
  const general = (part: GeneralPart, own?: { first: ReactNode; extra: ReactNode }) => (
    <GeneralSettings services={services} save={save} onState={setState} part={part} {...own} />
  );
  return (
    <div className="settings" data-view-place="page" ref={root}>
      <h2 className="settings__title">Settings</h2>
      <div className="settings__head">
        {project && projectId !== undefined && (
          <TabList
            className="settings__tabs"
            label="Settings"
            tabClass="settings__tab"
            tabs={TABS.map((id) => ({
              id,
              label: id === "global" ? "Global" : `Project: ${visible(project.name(projectId))}`,
            }))}
            selected={shown}
            onSelect={(id) => setTab(id)}
            tabId={(id) => `settings-tab-${id}`}
            panelId={() => "settings-tabpanel"}
            startsView
          />
        )}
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
            {general("documents")}
            {general("agent", {
              first: <GlobalAgent services={services} save={save} onState={setState} />,
              extra: (
                <>
                  {services.usage && <UsageSection usage={services.usage} nested />}
                  <GlobalPause
                    value={pauseAfter}
                    save={(value) => save("claude.pauseAfterMinutes", value)}
                    onState={setState}
                  />
                  <GlobalKeepGoing
                    value={keepGoing}
                    save={(value) => save("claude.keepGoingAfterMinutes", value)}
                    onState={setState}
                  />
                </>
              ),
            })}
            <GlobalTaskRules services={services} save={save} onState={setState} />
            <ShortcutSettings services={services} save={save} onState={setState} />
            <Advanced
              tab="global"
              open={advanced.includes("global")}
              onToggle={(open) => setAdvanced("global", open)}
            >
              <TerminalServiceSection services={services} save={save} onState={setState} />
              {general("rendering")}
            </Advanced>
          </>
        ) : (
          project &&
          projectId !== undefined && (
            <>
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
              <ProjectAgent
                services={services}
                project={project}
                projectId={projectId}
                onState={setState}
              />
              <Sub id="settings-project-files-search" title="Files and search">
                <ProjectExcludeSettings
                  projectId={projectId}
                  services={project}
                  onState={setState}
                />
              </Sub>
              <ProjectOnClose
                services={services}
                project={project}
                projectId={projectId}
                onState={setState}
              />
              <ProjectTaskRules
                services={services}
                project={project}
                projectId={projectId}
                onState={setState}
              />
              <WidgetsGroup
                own={(id) =>
                  id === "jira" ? (
                    <JiraSection services={services} scope={projectScope} projectId={projectId} />
                  ) : null
                }
              />
            </>
          )
        )}
      </div>
    </div>
  );
}

/**
 * Its content stays in the page (hidden), so a link to a section inside it finds it and opens the
 * group.
 */
function Advanced({
  tab,
  open,
  onToggle,
  children,
}: {
  tab: SettingsTab;
  open: boolean;
  onToggle(open: boolean): void;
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
      <div id={`${id}-body`} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

/**
 * Which widgets show and their order are chosen in the Widgets tab. Each subgroup's heading id is
 * where ⋯ › Settings for this widget lands.
 */
function WidgetsGroup({ own }: { own(id: WidgetId): ReactNode }) {
  return (
    <Group id="settings-widgets" title="Widgets">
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
                    {WIDGET_INFO[id].title}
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

function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="settings__section settings__group" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  );
}

/**
 * The change to Claude Code's settings is shown before it is made; only `statusLine` is written,
 * and only if the file is still the one shown. `nested`: a part of the Claude Code group.
 */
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
          // The refusal stays said.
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
      info="Read from Claude Code's statusline: Kodare's command is put in its settings, and your own statusline command still runs."
    >
      {state === null && error === null && <Loading className="settings__note" />}
      {state && (
        <dl className="settings__values">
          <dt>Status</dt>
          <dd>
            {state.installed
              ? "Installed"
              : state.otherPath
                ? "Installed for another Kodare"
                : "Not installed"}
          </dd>
          <dt>Writes to</dt>
          <dd>
            <PathText path={state.path} />
          </dd>
        </dl>
      )}
      {state?.note && <ErrorLine>{visible(state.note)}</ErrorLine>}
      {state?.problem && <ErrorLine>{visible(state.problem)}</ErrorLine>}
      {state && !state.problem && (
        <div className="settings__actions">
          {(state.installed || state.otherPath) && (
            <Button busy={busy} onClick={() => run(usage.uninstall)}>
              Remove
            </Button>
          )}
          {!state.installed && (
            <Button onClick={() => (load(), setPreview(true))}>
              {state.otherPath ? "Repair…" : "Install…"}
            </Button>
          )}
        </div>
      )}
      {state && !state.problem && (state.installed || state.otherPath) && (
        <div className="settings__preview" role="region" aria-label="What Remove puts back">
          {state.recordMissing ? (
            <ErrorLine>
              Your earlier statusline is not known: Remove only deletes <code>statusLine</code>.
            </ErrorLine>
          ) : (
            <>
              <p className="settings__note">
                Remove puts back <code>statusLine</code>:
              </p>
              <pre>{state.restores === null ? "(not set)" : visible(state.restores)}</pre>
            </>
          )}
        </div>
      )}
      {state && preview && !state.installed && (
        <BlockPreview
          title={`${state.otherPath ? "Repair" : "Install"} the statusline command`}
          intro={
            <>
              <code>statusLine</code> in Claude Code&apos;s settings. Nothing else in the file
              changes.
              {state.backupDir !== null && (
                <>
                  {" "}
                  Backup: <code>{visible(state.backupDir)}</code>
                </>
              )}
            </>
          }
          before={state.current}
          after={state.proposed}
          confirmLabel={state.otherPath ? "Repair" : "Install"}
          busy={busy}
          error={error}
          onConfirm={() => run(usage.install)}
          onCancel={() => setPreview(false)}
        />
      )}
      {error !== null && !preview && <ErrorLine>{visible(error)}</ErrorLine>}
    </Sub>
  );
}
