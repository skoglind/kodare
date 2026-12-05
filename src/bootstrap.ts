// Composition root (F-M2-A-06): creates the stores and services and starts the app's side effects in a fixed order.
// Kept free of React rendering so it is tested with a fake IPC (src/bootstrap.test.ts); main.tsx only renders.
// Per-project state lives in one session per open project (src/session/, T-M9-00): watching, settings reload and
// the documents restore are modules of their own.
import { setShortcutOverrides } from "./ui/shortcuts";
import { focusReturnStore, focusTerminal } from "./ui/focusReturn";
import {
  createClaudeWaiting,
  createWaitingNotifier,
  linkClaudeWaiting,
} from "./state/claudeWaiting";
import { fieldDraftsOf, requestSettingsTab } from "./ui/settings/fieldDrafts";
import {
  currentText,
  DECISION_HISTORY_VIEW,
  defaultMode,
  decisionViewOf,
  gitHistoryView,
  isDirty,
  isEditableText,
  sameTabSet,
  taskOf,
  taskViewOf,
  rootArg,
  viewOf,
} from "./state/documents";
import { formatJs } from "./ui/documents/format/formatter";
import type { AppServices } from "./App";
import type { Ipc } from "./ipc/commands";
import { toIpcError } from "./ipc/errors";
import { createZoomControl, ZOOM_DEFAULT } from "./ui/appearance";
import { APP_BUILD, buildSummary, fullVersion } from "./appBuild";
import { createCloseFlow, type CloseFlow } from "./state/closeFlow";
import { createKodareMdDrafts, isUnsaved, KODARE_MD_DRAFT_ID } from "./state/kodareMdDrafts";
import { KODARE_MD_BLOCK, KODARE_MD_VERSION, renderKodareMd } from "./ui/integration/kodareMd";
import {
  CLAUDE_MD_BLOCK,
  CLAUDE_MD_VERSION,
  blockAiwsDir,
  integrationPaths,
  renderClaudeMd,
  type BlockAiws,
} from "./ui/integration/claudeMd";
import type { ManagedFileServices } from "./ui/integration/ClaudeMdSection";
import type { IntegrationViewServices } from "./ui/integration/IntegrationSection";
import { onProjectOpen as onIntegrationOpen } from "./ui/integration/integration";
import { createSetupOffers, setupOffer, type SetupServices } from "./ui/setup/setupOffer";
import { createActivityStore, linkActivity, type ActivityStoreApi } from "./state/activity";
import { restoreThenListen } from "./state/cli";
import { createPersistentStore, type Persistence } from "./state/persistence";
import type { ProjectStoreApi } from "./state/projectStore";
import { settingsAdvancedOf } from "./state/projects";
import type { Baseline, DropMessage } from "./ipc/types";
import type { RenderTerminal } from "./terminal/TerminalHost";
import { createDocumentsStore, type OpenTarget } from "./state/documentsStore";
import { createDocumentsWindowLink } from "./documentsWindow/mainLink";
import { createDraftKeeper, unkeptCount, type DraftKeeper } from "./state/drafts";
import { createRunNotice } from "./state/runNotice";
import { createUpdateNotice } from "./state/updateNotice";
import { movePaths, parentOf } from "./state/explorer";
import { createNavigation } from "./state/navigation";
import { touchRecent } from "./state/quickOpen";
import { savedDocuments } from "./state/restore";
import type { DocumentsHostValue } from "./ui/documents/DocumentsHost";
import { pruneViews, resetPageRuns, viewsOf } from "./ui/documents/viewState";
import {
  editorPrefsStore,
  projectIndentOf,
  setProjectIndent,
  TAB_WIDTH_DEFAULT,
} from "./ui/documents/editorPrefs";
import { runDocumentCommand } from "./ui/documents/documentCommands";
import { createProjectTrust, isTrusted } from "./state/projectTrust";
import { createTerminalGate } from "./state/terminalGate";
import { createDecisionsStore, entryOf, summaryOf } from "./state/decisions";
import { waitingAfter } from "./ui/documents/decision/render";
import { DECISION_SETTINGS } from "./widgets/decisions/AutoChip";
import { createTasksStore, taskEntryOf, validTaskId } from "./state/tasks";
import {
  hasTaskEdits,
  saveTaskEdit,
  taskEdits,
  taskIdsWithEdits,
} from "./ui/documents/task/taskEdits";
import { createAiwsServices } from "./session/aiwsActions";
import { createStatusPoller } from "./terminal/statusPoller";
import { createClaudeWorklog } from "./terminal/claudeWorklog";
import { createClaudeHooks } from "./state/claudeHooks";
import type { ExplorerServices, FolderChanges } from "./ui/explorer/ExplorerHost";
import {
  createFontSizeControl,
  createTerminalHost,
  createTerminalSettings,
  type TerminalSettingsStore,
} from "./terminal/liveTerminals";
import {
  createProjectSession,
  sourcesOf,
  type ProjectSession,
  type ProjectSources,
} from "./session/projectSession";
import { AIWS_CHANGED, createWatching } from "./session/watching";
import { trackWorklog } from "./session/worklogTracking";
import { createSettingsReload } from "./session/settingsReload";
import { restoreDocuments } from "./session/documentsRestore";
import { createGlobalSettingsStore, type GlobalSettingsStore } from "./state/settingsStore";
import {
  createProjectSettingsStore,
  forgetProjectSettings,
  settingsOf,
  type ProjectSettingsStore,
} from "./state/projectSettingsStore";
import { gitWidget } from "./widgets/git/GitWidget";
import { agentsWidget } from "./widgets/agents/AgentsWidget";
import { AGENTS_BACKOFF } from "./widgets/agents/polling";
import { claudeWidget, USAGE_HOOK_MOVED } from "./widgets/claude/ClaudeWidget";
import { jiraWidget } from "./widgets/jira/JiraWidget";
import { JIRA_SETTINGS, JiraFailed } from "./widgets/jira/setup";
import { openSettingsAt } from "./widgets/SettingsButton";
import { githubWidget } from "./widgets/github/GithubWidget";
import type { TransitionServices } from "./widgets/jira/useTransitions";
import { activityWidget } from "./widgets/activity/ActivityWidget";
import { changelogWidget, createReleaseChoice } from "./widgets/changelog/ChangelogWidget";
import {
  decisionsTab,
  decisionsWidget,
  type DecisionsWidgetServices,
} from "./widgets/decisions/DecisionsWidget";
import { tasksWidget, type TasksWidgetServices } from "./widgets/tasks/TasksWidget";
import { tasksTab } from "./widgets/tasks/TasksTab";
import { countdownOf } from "./widgets/decisions/countdown";
import { createDecisionAuto } from "./state/decisionAuto";
import { createDecisionNotices } from "./state/decisionNotices";
import { createDecisionTell } from "./state/decisionTell";
import { createDecisionDrafts, unsentDrafts } from "./ui/documents/decision/drafts";
import { syncInboxProjects } from "./inbox/sync";
import { createInboxLink, unsentAnswerItems } from "./inbox/mainLink";
import type { DecisionAnswering } from "./ui/documents/decision/DecisionView";
import { createSource, type Source } from "./state/sources";
import type {
  ActivityView,
  AgentsList,
  ChangelogView,
  GitStatus,
  JiraSearch,
  GithubInbox,
  SettingPatch,
  UsageSnapshot,
} from "./ipc/types";
import type { WorkspaceServices } from "./widgets/WorkspaceHost";
import type { NoticeLevel } from "./state/notices";

export interface Booted {
  store: ProjectStoreApi;
  persistence: Persistence;
  activity: ActivityStoreApi;
  terminalSettings: TerminalSettingsStore;
  /** The global settings as last loaded (Workspace panel, Settings view). */
  globalSettings: GlobalSettingsStore;
  /** Each open project's own settings (D-103). */
  projectSettings: ProjectSettingsStore;
  /** The Workspace panel's widgets and settings (T-M9-02). */
  workspace: WorkspaceServices;
  /** Data sources per project (T-M9-03): null for a project that is not open. */
  sources: {
    git(projectId: string): Source<GitStatus> | null;
    /** Claude Code sessions, shared by all projects (T-M10-02). */
    agents(all: boolean): Source<AgentsList>;
    /** A project's Activity and Changelog (T-M12-02, -03). */
    activity(projectId: string): Source<ActivityView> | null;
    changelog(projectId: string): Source<ChangelogView> | null;
    /** The Jira status changes the widget and issue documents use (T-M11-05). */
    jiraTransitions: TransitionServices;
  };
  renderTerminal: RenderTerminal;
  explorer: ExplorerServices;
  documents: DocumentsHostValue;
  services: AppServices;
  /**
   * Registers work to finish before the window closes (pending writes). All of it runs, in parallel, before the
   * project and app state are flushed and the backend is told to close (AC-M1-20).
   */
  onBeforeClose(flush: () => Promise<void>): void;
  /** What a close request runs (exposed for tests). */
  closeRequested(): Promise<void>;
  /** The close questions (T-M4-06), shown by App. */
  closeFlow: CloseFlow;
  /** Settles when the settings are loaded and the session is restored. */
  ready: Promise<void>;
}

export function bootstrap(
  ipc: Ipc,
  native: Pick<AppServices, "pickDirectory" | "toggleFullscreen">,
): Booted {
  const { store, persistence } = createPersistentStore(ipc);
  const notify = (text: string, level?: NoticeLevel) => store.getState().notify(text, level);

  // One session per open project (T-M9-00): created when the project opens, disposed once when it closes.
  const sessions = new Map<string, ProjectSession>();
  const session = (projectId: string) => sessions.get(projectId);
  /** Each open project's drafts of unsaved documents (J12, D-144). */
  const draftKeepers = new Map<string, DraftKeeper>();
  const allSessions = () => sessions.values();
  // The Documents window (TASK-000090, DEC-000042): where a document is, what goes there by the setting, its files in
  // the watch sets, "Move to window", and its unsaved documents taken back before projects or Kodare close.
  const documentsWindowLink = createDocumentsWindowLink({
    ipc,
    openIn: () => globalSettings.getState().settings?.documents?.openIn ?? "panel",
    documents: (projectId) => session(projectId)?.docs,
    showPanel: (projectId) => {
      if (store.getState().activeId !== projectId) store.getState().activate(projectId);
      showDocuments(projectId);
    },
    // The Documents window's terminal was refused by the terminal gate (TASK-000117): the project's panes show it.
    showTerminals: (projectId) => {
      if (store.getState().activeId !== projectId) store.getState().activate(projectId);
    },
    windowFilesChanged: (projectId) => watching.send(projectId),
    notify: (text, level) => notify(text, level),
  });
  /** Documents is shown for an open unless the open goes to the Documents window. */
  const showDocumentsFor = (projectId: string, target: OpenTarget) => {
    if (!documentsWindowLink.takes(projectId, target)) showDocuments(projectId);
  };

  // Terminals (M2): global font size and scrollback, applied to all panes; font steps wait for the loaded size.
  const terminalSettings = createTerminalSettings();
  const fontSize = createFontSizeControl(terminalSettings, (size) =>
    ipc
      .settingsSetFontSize(size)
      .catch((e) => notify(`Could not save the font size: ${toIpcError(e).message}`)),
  );

  // Watching and settings reload (T-M4-03, T-M4-05).
  const watching = createWatching({
    ipc,
    store,
    session,
    sessions: allSessions,
    notify,
    globalSettingsChanged: () => settings.reloadGlobal(),
    projectSettingsChanged: (id) => settings.checkProject(id),
    windowFiles: (id, root) => documentsWindowLink.windowFiles(id, root),
  });
  const globalSettings = createGlobalSettingsStore();
  const projectSettings = createProjectSettingsStore();
  const settings = createSettingsReload({
    ipc,
    store,
    terminalSettings,
    fontSize,
    globalSettings,
    projectSettings,
    session,
    sessions: allSessions,
    notify,
    relist: (id) => watching.relist(id),
  });

  // Tab markers (AC-M2-24) and recorded terminal directories (AC-M2-25).
  const activity = createActivityStore();
  linkActivity(activity, store);
  // While Kodare is hidden (minimized), terminal status is still asked now and then when the desktop notification
  // that Claude Code asks or waits is on (T-INV-19): otherwise nothing would notice it then.
  const terminalStatus = createStatusPoller(ipc, {
    pollWhileHidden: () => globalSettings.getState().settings?.claude.notifyWaiting ?? false,
  });
  // Claude Code asking or waiting for the user per project (T-INV-19, WB-01, DEC-000014): the project tab's marker and
  // the statusbar for background projects; the desktop notification when `claude.notifyWaiting` is on.
  const projectName = (id: string) => store.getState().projects.find((p) => p.id === id)?.name;
  const notifyWaiting = createWaitingNotifier({
    enabled: () => globalSettings.getState().settings?.claude.notifyWaiting ?? false,
    send: (projectId, kind) => {
      const project = projectName(projectId);
      if (project === undefined) return;
      Promise.resolve()
        .then(() => ipc.claudeWaitingNotify({ projectId, project, asking: kind === "asking" }))
        .catch(() => undefined);
    },
  });
  const claudeWaiting = createClaudeWaiting({
    isActive: (id) => store.getState().activeId === id,
    onEpisode: notifyWaiting,
  });
  linkClaudeWaiting(claudeWaiting, store);
  // Each project's Claude terminal hook status, for the Agents widget and the statusbar (T-INV-53, WB-11).
  const claudeHooks = createClaudeHooks();
  // The rolling worklog (T-M4-15, REQ-WLOG-02, -04): each project's worklog folder with its root (T-M5-06), created
  // when the project opens in an AI workspace that exists (D-118; null while that runs, undefined when it failed,
  // there is none or the write gate refused it, H9: then Claude gets no save line). The resume line is Claude Code's
  // first prompt, given by the backend when it starts Claude (D-069).
  // The line that tells Claude Code a decision was answered waits for an idle Claude Code: each status report of a
  // project's Claude terminal tries it again (T-DEC-07; set once the decisions store exists, below).
  let pokeDecisionTell: (projectId: string) => void = () => undefined;
  const claudeWorklog = createClaudeWorklog({
    worklog: (projectId) => session(projectId)?.worklog,
    fingerprint: (projectId, file) =>
      ipc.fsStat(projectId, file.path, file.root).then(
        (s) => `${s.mtimeNs}:${s.size}`,
        () => null,
      ),
    changed: (projectId) => {
      const hook = claudeWorklog.hookStatus(projectId);
      claudeWaiting.getState().report(projectId, hook);
      claudeHooks.getState().report(projectId, hook);
      pokeDecisionTell(projectId);
    },
  });
  // Diagnosis (TASK-000086): the Claude terminals' last inputs and what each did to the prompt's state; read by the
  // real-Claude E2E run when a send is refused. In memory only.
  Object.assign(globalThis, { kodareClaudeInputTrace: () => claudeWorklog.inputTrace?.() ?? [] });

  /**
   * The AI workspace as KODARE.md and CLAUDE.md name it (D-315, D-320, REQ-INT-08): its folder inside the project;
   * outside it `~/…` beneath the home folder, else the absolute path (DEC-000015 `aiws_path`, TASK-000071), with the
   * block's warning that it may be elsewhere on another machine.
   */
  const blockAiws = async (id: string): Promise<BlockAiws> => {
    const aiws = await ipc.aiwsStatus(id);
    const dir = blockAiwsDir(aiws);
    // The Kodare layout (TASK-000078/80): `.kodare/` is the AI workspace; KODARE.md is in it, the block in .claude/.
    const layout = aiws.insideRoot && aiws.wirePath === ".kodare";
    return { dir: dir || "workspace", outside: !aiws.insideRoot, layout };
  };
  const pathsOf = async (id: string) => integrationPaths((await blockAiws(id)).layout ?? false);
  /** Reads a text file of the project for Settings' KODARE.md / CLAUDE.md; null when it is not there. */
  const readManaged = async (id: string, path: string) => {
    try {
      const file = await ipc.fsReadFile(id, path, true);
      if (file.kind !== "text") throw new Error(`${path} is not a text file`);
      return { text: file.text, baseline: file.baseline };
    } catch (e) {
      if (toIpcError(e).kind === "NotFound") return null;
      throw e;
    }
  };
  /** Writes it through the documents' save; a missing folder of its path (`.claude/`) is created first. */
  const writeManaged = async (
    id: string,
    path: string,
    text: string,
    baseline: Baseline | null,
  ) => {
    const slash = path.lastIndexOf("/");
    if (slash > 0 && baseline === null) {
      try {
        await ipc.fsCreateDir(id, "", path.slice(0, slash));
      } catch (e) {
        if (toIpcError(e).kind !== "AlreadyExists") throw e;
      }
    }
    return ipc.fsWriteFile(id, path, text, baseline, false);
  };

  // The KODARE.md text in Settings (D-107), through the documents' read and save (baseline, backups); one draft per
  // project, kept across Settings tab switches and asked about when the project or the window closes (RV-03).
  const kodareMdFile: ManagedFileServices = {
    read: async (id) => readManaged(id, (await pathsOf(id)).kodareMd),
    write: async (id, text, baseline) =>
      writeManaged(id, (await pathsOf(id)).kodareMd, text, baseline),
    // Kodare's section (TASK-000069, J8): the template rendered with the AI workspace as seen from the root — its
    // folder inside the project, else the value as configured (`../ai`, `~/notes`), never this machine's absolute path.
    plan: async (id, text, confirmed) => {
      const { dir, layout } = await blockAiws(id);
      return ipc.managedBlockPlan(
        text,
        KODARE_MD_BLOCK,
        KODARE_MD_VERSION,
        renderKodareMd(dir, layout),
        "top",
        confirmed,
      );
    },
  };
  const kodareMdDrafts = createKodareMdDrafts(kodareMdFile);
  // The project's CLAUDE.md with Kodare's block at its end (TASK-000070, REQ-INT-04), through the same save.
  const claudeMd: ManagedFileServices = {
    read: async (id) => readManaged(id, (await pathsOf(id)).claudeMd),
    write: async (id, text, baseline) =>
      writeManaged(id, (await pathsOf(id)).claudeMd, text, baseline),
    plan: async (id, text, confirmed) =>
      ipc.managedBlockPlan(
        text,
        CLAUDE_MD_BLOCK,
        CLAUDE_MD_VERSION,
        renderClaudeMd(await blockAiws(id)),
        "bottom",
        confirmed,
      ),
  };
  // Kodare's parts of a project in one view, and the check when it opens (TASK-000071, REQ-INT-06 / -07).
  const integration: IntegrationViewServices = {
    aiwsStatus: (id) => ipc.aiwsStatus(id),
    kodareMd: kodareMdFile,
    claudeMd,
    names: (id) => pathsOf(id),
    // The initialization (TASK-000073): render, preview, then the safe send or a start with the line.
    init: {
      status: (id) => ipc.initStatus(id),
      render: (id) => ipc.initPromptRender(id),
      upperState: (id) => claudeWorklog.upperState(id),
      send: (id, line, paths) => claudeWorklog.sendPrompt(id, line, paths),
      start: (id, line, paths) => claudeWorklog.startWithPrompt(id, line, paths),
      delivered: (id, how) => ipc.initDelivered(id, how),
      copy: (text) => ipc.clipboardWrite("clipboard", text),
    },
    // TASK-000083: the rebuild into Kodare's layout, delivered like the initialization.
    rebuild: (id) => ipc.rebuildPromptRender(id),
  };
  // Setting a project up for Kodare (TASK-000065, D-326): the dialog over the shown project.
  const setupOffers = createSetupOffers();
  const setup: SetupServices = {
    offers: setupOffers,
    aiwsCreate: (id, path) => ipc.aiwsCreate(id, path),
    aiwsInitStructure: (id, path) => ipc.aiwsInitStructure(id, path),
    kodareMd: kodareMdFile,
    claudeMd,
    names: (id) => pathsOf(id),
    refresh: (id) => settings.checkProject(id),
    notify: (text) => notify(text, "info"),
  };
  /** Whether project `id` is offered the set-up now (its AI workspace missing, or `.kodare/` not set up yet). */
  const checkSetup = async (id: string) => {
    try {
      const aiws = await ipc.aiwsStatus(id);
      let entries: string[] | null = null;
      if (aiws.state === "ok" && aiws.insideRoot && aiws.wirePath === ".kodare")
        entries = (await ipc.fsListDir(id, ".kodare", true)).entries.map((e) => e.name);
      const offer = setupOffer(aiws, entries);
      if (offer) setupOffers.getState().offer(id, offer);
    } catch {
      // Not asked: the AI workspace section and the Integration view say what is wrong.
    }
  };

  // Each open project's decisions (T-M7-01, D-176): one channel for every project, subscribed once per page load;
  // a project's summary is listed when it opens and dropped when it closes. A channel that cannot be set up is the
  // store's `live` state (the summaries still load; the widget says they do not follow changes).
  const decisions = createDecisionsStore({
    listen: (onUpdate) => ipc.decisionsListen(onUpdate),
    list: (id, fresh) => ipc.decisionsList(id, fresh),
    show: (id, decisionId) => ipc.decisionShow(id, decisionId),
    archived: (id) => ipc.decisionsArchived(id),
  });
  void decisions.getState().start();
  // After an answer is saved in Kodare, one line into the project's idle Claude Code (T-DEC-07, DEC-000014
  // `tell_claude` = auto; `decisions.tellClaude`, default on).
  const decisionTell = createDecisionTell(decisions, {
    enabled: () => globalSettings.getState().settings?.decisions?.tellClaude === true,
    tell: (projectId, line) => claudeWorklog.tell(projectId, line),
  });
  pokeDecisionTell = (projectId) => decisionTell.poke(projectId);
  // Each open project's tasks (T-TASK-d; D-200): like the decisions, one channel for every project; the Tasks widget,
  // the Tasks tab and (T-TASK-e) the task document and the Tasks window all read this one store.
  const tasks = createTasksStore({
    listen: (onUpdate) => ipc.tasksListen(onUpdate),
    list: (id, fresh) => ipc.tasksList(id, fresh),
    show: (id, taskId) => ipc.taskShow(id, taskId),
    update: (id, taskId, sha, fields) => ipc.taskUpdate(id, taskId, sha, fields),
    setStatus: (id, taskId, status, reason) => ipc.taskSetStatus(id, taskId, status, reason),
    reorder: (id, taskId, position) => ipc.taskReorder(id, taskId, position),
    comment: (id, taskId, text) => ipc.taskComment(id, taskId, text),
    create: (id, title, top) => ipc.taskCreate(id, title, top),
    archive: (id, taskId) => ipc.taskArchive(id, taskId),
    delete: (id, taskId, sha) => ipc.taskDelete(id, taskId, sha),
    archived: (id) => ipc.tasksArchived(id),
  });
  void tasks.getState().start();
  // Answering (T-M7-04): the answer form's drafts (in memory, per decision) and auto mode's countdowns (D-165), which
  // follow the decisions store and commit Claude's proposal when one runs out; a pause is kept by the backend.
  const decisionAuto = createDecisionAuto(decisions, {
    status: (id) => ipc.decisionAutoStatus(id),
    set: (id, level, seconds) => ipc.decisionAutoSet(id, level, seconds),
    commit: (id, decisionId, sha) => ipc.decisionCommitProposal(id, decisionId, sha),
    pause: (id, decisionId, sha) => ipc.decisionProposalPause(id, decisionId, sha),
    paused: (id) => ipc.decisionProposalsPaused(id),
  });
  const decisionAnswering: DecisionAnswering = {
    drafts: createDecisionDrafts({
      answer: (id, decisionId, form, expected) =>
        ipc.decisionAnswer(id, decisionId, form, expected),
    }),
    auto: decisionAuto,
  };
  // Its unsent answers (named in the close question) and its file links, opened here in Documents (T-M7-07).
  const inboxLink = createInboxLink({
    listen: (onEvent) => ipc.inboxMainListen(onEvent),
    openFile: (projectId, path, line) => {
      if (!store.getState().projects.some((p) => p.id === projectId)) return;
      store.getState().activate(projectId);
      showDocumentsFor(projectId, { kind: "file", path, options: {} });
      documentsOf(projectId)
        .getState()
        .open(path, line !== null ? { goto: { line } } : { preview: true });
    },
    // A clicked desktop notification (D-187): the backend brought the window to the front.
    openDecision: (projectId, decisionId) => openDecisionTab(projectId, decisionId),
    // A card of the Tasks window (T-TASK-e): the task's document here (the backend brought the window to the front).
    openTask: (projectId, taskId) => openTaskTab(projectId, taskId),
    // A clicked "Claude Code is asking you" notification (T-INV-19): the project, its Claude terminal focused.
    showProject: (projectId) => {
      if (!store.getState().projects.some((p) => p.id === projectId)) return;
      store.getState().activate(projectId);
      setTimeout(() => focusTerminal(projectId, "claude"), 0);
    },
    // The Inbox window's auto mode chip (T-INV-48, WB-24): the project's Decisions settings, its heading focused (the
    // backend brought this window to the front).
    openSettings: (projectId) => {
      if (!store.getState().projects.some((p) => p.id === projectId)) return;
      store.getState().activate(projectId);
      openDecisionSettings(projectId, true);
    },
  });
  void inboxLink.start();

  // One trust per project (D-135, T-TRUST-01): read when the project opens, changed only by the user's click. A
  // revoke forgets every "Run page" click of the project before the views see the new state, so its pages wait
  // behind their gates again at once.
  const projectTrust = createProjectTrust({
    status: (id) => ipc.projectTrustStatus(id),
    set: async (id, trusted) => {
      const after = await ipc.projectTrustSet(id, trusted);
      if (!after.trusted) resetPageRuns(id);
      // The Jira site may be accepted (or asked about) now.
      jiraSource.trigger();
      // So may the AI workspace outside the project (D-135): its status is asked again, and the worklog, the
      // Explorer node and Settings follow it (T-M5-07/08).
      void settings.checkProject(id);
      return after;
    },
  });
  // The terminal gate (T-INV-11, SEC-07): read when the project opens; a project trusted anywhere (the gate's "Trust
  // and start", the notice, Settings) starts its terminals. A later revoke leaves running terminals alone.
  const terminalGate = createTerminalGate({
    status: (id) => ipc.terminalGateStatus(id),
    start: (id) => ipc.terminalGateStart(id),
  });
  projectTrust.subscribe((now, before) => {
    for (const [id, entry] of Object.entries(now.byProject))
      if (isTrusted(entry) && !isTrusted(before.byProject[id])) terminalGate.getState().allow(id);
  });
  const renderTerminal = createTerminalHost(
    ipc,
    terminalSettings,
    notify,
    {
      setCwd: (id, role, cwd) => store.getState().setTerminalCwd(id, role, cwd),
      activity,
      isActive: (id) => store.getState().activeId === id,
      // Ctrl+click on a link in terminal output (T-INV-58, D-198): web addresses through `open_url` (the document-link
      // gate), project files in Documents at their line, through the same path as Ctrl+P and search hits.
      links: {
        isFile: (projectId, path) =>
          ipc.fsStat(projectId, path).then(
            (s) => s.kind === "file",
            () => false,
          ),
        open: (projectId, target) => {
          if (target.kind === "url") {
            ipc
              .openUrl(target.url)
              .catch((e) => notify(`Could not open the link: ${toIpcError(e).message}`));
            return;
          }
          if (!store.getState().projects.some((p) => p.id === projectId)) return;
          void navigation.openAt(projectId, target.path, {
            goto:
              target.line === null
                ? undefined
                : {
                    line: target.line,
                    ...(target.column !== null
                      ? { range: [target.column - 1, target.column - 1] as [number, number] }
                      : {}),
                  },
            focus: target.line === null,
            preview: true,
          });
        },
      },
    },
    terminalStatus,
    claudeWorklog,
    { gate: terminalGate, trust: projectTrust, aiTools: () => ipc.aiToolStatus() },
  );

  // Close questions (T-M4-06): unsaved documents (and the KODARE.md text, RV-03; unsent decision answers here and in
  // the Inbox window, T-M7-07; task documents' unsaved edits, T-TASK-g), then running jobs, then — once confirmed — Claude's status (T-SAFE-01), for the window
  // or one project. Claude Code ends with its terminal; nothing like `/exit` is typed.
  const unsentAnswers = (projectId: string) =>
    unsentAnswerItems({
      here: unsentDrafts(decisionAnswering.drafts.getState().drafts).filter(
        (d) => d.projectId === projectId,
      ),
      there: inboxLink.drafts(projectId),
      title: (decisionId) => entryOf(decisions.getState(), projectId, decisionId)?.title ?? null,
      showHere: (decisionId) => {
        store.getState().activate(projectId);
        showDocuments(projectId);
        documentsOf(projectId).getState().openView(decisionViewOf(decisionId));
      },
      showThere: (decisionId) => {
        Promise.resolve()
          .then(() => ipc.inboxOpen(projectId, decisionId))
          .catch(() => undefined);
      },
      notify,
    });
  // A task document's unsaved edits (T-TASK-g): saved as its Save does, or said why not (the edits are kept).
  const taskTitle = (projectId: string, taskId: string) => {
    const title = taskEntryOf(tasks.getState(), projectId, taskId)?.title;
    return title ? `${taskId} · ${title}` : taskId;
  };
  const saveTaskEdits = async (projectId: string, taskId: string): Promise<boolean> => {
    const result = await saveTaskEdit(tasks, taskEdits, projectId, taskId);
    if (typeof result === "string") return true;
    notify(`${taskTitle(projectId, taskId)} was not saved: ${result.failed}`);
    return false;
  };
  const unsavedTasks = (projectId: string) =>
    taskIdsWithEdits(taskEdits.getState(), projectId).map((taskId) => ({
      id: `task-edits:${taskId}`,
      title: `${taskTitle(projectId, taskId)} (task)`,
      save: () => saveTaskEdits(projectId, taskId),
      show: () => openTaskTab(projectId, taskId),
    }));
  const closeFlow = createCloseFlow({
    projects: () => store.getState().projects,
    documents: (projectId) => session(projectId)?.docs,
    other: (projectId) => [
      ...unsavedTasks(projectId),
      ...unsentAnswers(projectId),
      ...(isUnsaved(kodareMdDrafts.getState().byProject[projectId])
        ? [
            {
              id: KODARE_MD_DRAFT_ID,
              title: "KODARE.md (Settings)",
              save: async () => {
                const saved = await kodareMdDrafts.getState().save(projectId);
                if (!saved) notify("KODARE.md was not saved; Settings shows why.");
                return saved;
              },
              show: () => {
                store.getState().activate(projectId);
                showDocuments(projectId);
                documentsOf(projectId).getState().openView("settings");
                requestSettingsTab(projectId, "project");
              },
            },
          ]
        : []),
      // Settings fields typed into but not saved yet (T-INV-05, BL-08).
      ...fieldDraftsOf(projectId).map(([key, d]) => ({
        id: `settings-field:${key}`,
        title: `${d.label} (Settings, not saved)`,
        save: () => {
          d.commit();
          return Promise.resolve(true);
        },
        show: () => {
          store.getState().activate(projectId);
          showDocuments(projectId);
          documentsOf(projectId).getState().openView("settings");
          requestSettingsTab(projectId, d.tab);
          setTimeout(() => d.focus(), 0);
        },
      })),
    ],
    show: (projectId, docId) => {
      store.getState().activate(projectId);
      showDocuments(projectId);
      session(projectId)?.docs.getState().activate(docId);
    },
    // The Documents window's shells of those projects too (TASK-000117): closing a project or Kodare ends them.
    terminals: async (projectIds) => {
      const [own, documents] = await Promise.all([
        terminalStatus.check(projectIds),
        ipc.ptyDocumentsStatus([...projectIds]),
      ]);
      return [...own, ...documents.map((s) => ({ ...s, role: "documents" as const }))];
    },
    unsent: (sessionId) => claudeWorklog.unsent(sessionId),
    notify,
    // What runs in the terminals now (the poller may be paused while the window is hidden), then the save line.
    claudeSave: async (projectIds) => {
      await terminalStatus.check(projectIds).catch(() => undefined);
      return claudeWorklog.save(projectIds);
    },
  });

  // Close: the questions (the backend's timeout waits while they are open), then every registered flush, then
  // project and app state, then the backend closes the window. Cancel keeps everything (AC-M4-09..12).
  const beforeClose: (() => Promise<void>)[] = [
    () => fontSize.flush(),
    // Each terminal's directory read once more (F-T-M2-07-07, BL-12): a `cd` in the last 2 s before the close is
    // recorded too — `check` reports to the terminals' watchers, which update the project state flushed next.
    () =>
      terminalStatus
        .check(store.getState().projects.map((p) => p.id))
        .then(() => undefined)
        .catch(() => undefined),
  ];
  const closeRequested = async () => {
    // A project's close questions are open: they are answered first (F-T-M4-06-05).
    if (closeFlow.asking()) {
      await ipc
        .windowCloseCancel()
        .catch((e) => notify(`Could not keep the window open: ${toIpcError(e).message}`));
      notify(
        "Answer the open question about closing a project first, then close the window again.",
      );
      return;
    }
    // The Documents window's unsaved documents come back here first, so the questions ask about them (TASK-000090).
    await documentsWindowLink.takeBack(store.getState().projects.map((p) => p.id));
    const go = await closeFlow.confirm(
      store.getState().projects.map((p) => p.id),
      {
        window: true,
        onAsk: () =>
          ipc
            .windowCloseHold(true)
            .catch((e) =>
              notify(`The window may close before you answer: ${toIpcError(e).message}`),
            ),
        // Answered: the flush below has the backend's timeout again (F-T-M4-06-04).
        onAnswered: () => ipc.windowCloseHold(false),
      },
    );
    if (!go) {
      await ipc
        .windowCloseCancel()
        .catch((e) => notify(`Could not keep the window open: ${toIpcError(e).message}`));
      return;
    }
    // Everything unsaved was saved or its loss confirmed: this session's drafts go (J12).
    await Promise.all([
      ...[...draftKeepers.values()].map((k) => k.discardWritten()),
      ...beforeClose.map((flush) => flush().catch(() => undefined)),
    ]);
    await persistence.closeRequested();
  };
  // The session ends (logout, shutdown, SIGTERM; S-B5): nobody can answer a question, so none is asked and nothing
  // is typed into Claude Code (J2/J3) — what is pending is written, as after a forced close; the backend closes after
  // its deadline either way. Unsaved document text is kept as drafts when the user turned that on (J12, D-144); it is
  // offered for recovery at the next start.
  const sessionEnded = async () => {
    for (const docs of sessions.values()) docs.docs.getState().flushEdits();
    // What no draft keeps is lost: the backend leaves the count in its running marker, so the next start says so and
    // offers drafts (T-INV-16, STAB-03).
    const keep = globalSettings.getState().settings?.documents?.keepDrafts ?? false;
    let lost = 0;
    for (const s of sessions.values()) lost += unkeptCount(s.docs.getState().docs, keep);
    const reported =
      lost > 0
        ? Promise.resolve()
            .then(() => ipc.runUnsavedLost(lost))
            .catch(() => undefined)
        : Promise.resolve();
    await Promise.all([
      reported,
      ...[...draftKeepers.values()].map((k) => k.flush()),
      ...beforeClose.map((flush) => flush().catch(() => undefined)),
    ]);
    await persistence.closeRequested();
  };
  ipc
    .windowCloseListen(
      (reason) => void (reason === "sessionEnd" ? sessionEnded() : closeRequested()),
    )
    .catch((e) =>
      notify(`Pending changes may be lost on close: ${toIpcError(e).message}`, "error"),
    );

  const restored = restoreThenListen(store, persistence, ipc);
  // The Documents window's tabs and messages (TASK-000090).
  documentsWindowLink
    .start()
    .catch((e: unknown) =>
      notify(`The Documents window will not work: ${toIpcError(e).message}`, "error"),
    );
  // The Decision Inbox window (T-M7-06) follows the project tabs: the open projects and the active one, on change —
  // from the moment the session's projects are open (T-INV-07, WB-41: never the empty list of a fresh page).
  syncInboxProjects(store, (projects, active) => ipc.inboxSync(projects, active), restored);

  // Explorer (M3). Native drops arrive on one channel and go to whichever tree subscribes (the active project's).
  const dropListeners = new Set<(m: DropMessage) => void>();
  ipc
    .dropListen((m) => {
      // No tree takes drops (no project open, Explorer hidden): the token is discarded at once (F-T-M3-03-04).
      if (dropListeners.size === 0 && typeof m === "object" && "drop" in m) {
        void ipc.dropDiscard(m.drop.token).catch(() => undefined);
        notify("To copy files into the project, drop them onto a folder in the Explorer.", "info");
        return;
      }
      dropListeners.forEach((listener) => listener(m));
    })
    .catch((e) => notify(`Dropping files will not work: ${toIpcError(e).message}`));
  // Folders changed outside the Explorer (a document saved as a new file, a change on disk) re-list in the tree.
  const changes: FolderChanges = {
    subscribe: (projectId, listener) =>
      session(projectId)?.folderChanges.add(listener) ?? (() => {}),
  };

  const setRecents = (s: ProjectSession, list: string[]) => {
    s.recents = list;
    store.getState().setRecents(s.id, list);
  };
  const saveDocuments = (s: ProjectSession) => {
    if (!s.restoring) store.getState().setDocuments(s.id, savedDocuments(s.docs.getState()));
  };

  /** How often a collapsed GitHub or Jira widget's source reads, for its header count (T-INV-45). */
  const COLLAPSED_POLL_MS = 15 * 60_000;
  // Sources (T-M9-02, -03): one per project and kind, shared by the widgets and the statusbar; their intervals follow
  // the window's focus. A project's own are made with its session (`projectSources`, F-M9-A-03) and found there:
  // null without a session.
  let focused = typeof document === "undefined" || document.hasFocus();
  const projectSource =
    <K extends keyof ProjectSources>(kind: K) =>
    (projectId: string): ProjectSources[K] | null =>
      session(projectId)?.sources[kind] ?? null;
  const gitSourceFor = (projectId: string, s: ProjectSession): Source<GitStatus> => {
    const git = createSource<GitStatus>({
      fetch: () => ipc.gitStatus(projectId),
      // Changes come from the watcher; the interval catches what it cannot see (REQ-GIT-04).
      interval: 30_000,
      unfocusedInterval: 120_000,
      // A slow repository (T-INV-71, STAB-12, WA-06): four times longer, until a change on disk or a refresh.
      backoff: {
        idle: (g) => g.kind === "repository" && (g.slow || g.untrackedSkipped),
        after: 1,
        factor: 4,
      },
      describe: (e) => toIpcError(e).message,
    });
    s.gitChanges.add(() => git.trigger());
    return git;
  };
  const gitSource = projectSource("git");
  // Activity (T-M12-02): one source per project, read again when Git changes, a document is saved, a Jira issue
  // moves or the live sessions change (the backend recorded an observation), and every minute while shown.
  const activitySourceFor = (projectId: string, s: ProjectSession): Source<ActivityView> => {
    const activity = createSource<ActivityView>({
      fetch: () => ipc.activityRead(projectId),
      interval: 60_000,
      unfocusedInterval: 240_000,
      describe: (e) => toIpcError(e).message,
    });
    s.gitChanges.add(() => activity.trigger());
    return activity;
  };
  const activitySource = projectSource("activity");
  // A new derivation of a project's decisions may have recorded a decision created or closed (T-INV-54): its
  // Activity reads again.
  decisions.subscribe((now, before) => {
    if (now.byProject === before.byProject) return;
    for (const id of Object.keys(now.byProject)) {
      const revision = summaryOf(now, id)?.revision;
      if (revision !== undefined && revision !== summaryOf(before, id)?.revision)
        session(id)?.sources.activity?.trigger();
    }
  });
  // Changelog (T-M12-03): one source per project, read again when Git changes and every two minutes while shown;
  // the release the widget's picker chose (T-INV-44), else the unreleased commits.
  const changelogRelease = createReleaseChoice();
  const changelogSourceFor = (projectId: string, s: ProjectSession): Source<ChangelogView> => {
    const changelog = createSource<ChangelogView>({
      fetch: () =>
        ipc.changelogRead(projectId, changelogRelease.getState().byProject[projectId] ?? null),
      interval: 120_000,
      unfocusedInterval: 480_000,
      describe: (e) => toIpcError(e).message,
    });
    s.gitChanges.add(() => changelog.trigger());
    return changelog;
  };
  const changelogSource = projectSource("changelog");
  // Claude Code sessions (T-M10-02, AC-M10-04): one source for every project and the statusbar (one CLI call per
  // interval whatever is shown), and one with completed jobs (`--all`) for widgets that ask for them.
  const pollMs = (key: "pollSeconds" | "pollUnfocusedSeconds", fallback: number) => () =>
    (globalSettings.getState().settings?.claude[key] ?? fallback) * 1000;
  const agentSources = ([false, true] as const).map((all) =>
    createSource<AgentsList>({
      fetch: () => ipc.agentsList(all),
      interval: pollMs("pollSeconds", 15),
      unfocusedInterval: pollMs("pollUnfocusedSeconds", 60),
      // No sessions for a while: polled less often (J14, AC-M10-10').
      backoff: AGENTS_BACKOFF,
      describe: (e) => toIpcError(e).message,
    }),
  );
  agentSources.forEach((a) => a.setFocused(focused));
  // A change in the live sessions may have been recorded as an observation (T-M12-01): the Activity reads again.
  let liveSessions = "";
  agentSources[0]!.store.subscribe((now) => {
    if (now.data?.kind !== "sessions") return;
    const key = JSON.stringify(
      now.data.sessions.map((s) => [s.id, s.sessionId, s.pid, s.state, s.status, s.projects]),
    );
    if (key === liveSessions) return;
    liveSessions = key;
    for (const s of sessions.values()) s.sources.activity?.trigger();
  });
  // The keyboard shortcuts the user changed (D-108), in force as the settings are read.
  // Drafts of unsaved documents (J12, D-144): the setting applies at once; turning it off deletes every draft.
  globalSettings.subscribe((now, before) => {
    if (!now.settings) return;
    const on = now.settings.documents?.keepDrafts ?? false;
    const was = before.settings ? (before.settings.documents?.keepDrafts ?? false) : null;
    if (on === was) return;
    for (const keeper of draftKeepers.values()) keeper.setEnabled(on);
    if (was === true && !on)
      void ipc
        .draftsClear()
        .catch((e) => notify(`Could not delete the drafts: ${toIpcError(e).message}`));
  });
  // The global settings file, written: its version is the next baseline at once, and the file is read again for the
  // store (also without a watcher, F-M9-R-05).
  const writeGlobalSettings = async (patch: SettingPatch[], baseline: string | null) => {
    try {
      const version = await ipc.settingsWriteGlobal(patch, baseline);
      globalSettings.setState({ version });
    } catch (e) {
      // Refused as changed on disk: the file is read again, so "Save again" has the new baseline (F-M9-Q-05).
      if (toIpcError(e).kind === "Changed") await settings.reloadGlobal();
      throw e;
    }
    await settings.reloadGlobal();
  };
  // The zoom keys (T-INV-73, UX-15): `appearance.zoom`, which the backend applies to every window.
  const zoom = createZoomControl({
    current: () => globalSettings.getState().settings?.appearance?.zoom ?? ZOOM_DEFAULT,
    write: (value) =>
      writeGlobalSettings([{ key: "appearance.zoom", value }], globalSettings.getState().version),
    notify: (text) => notify(text, "error"),
  });
  // How the last run or this page's predecessor ended (T-INV-16, STAB-03): asked at once (told once per run), shown
  // once the settings say whether drafts are on; "Keep drafts" turns them on (offered once, DEC-000015).
  const runNotice = createRunNotice({
    status: () => ipc.runStatus(),
    draftsOn: () => globalSettings.getState().settings?.documents?.keepDrafts ?? false,
    turnOnDrafts: () =>
      writeGlobalSettings(
        [{ key: "documents.keepDrafts", value: true }],
        globalSettings.getState().version,
      ),
    offered: () => ipc.runDraftsOffered(),
  });
  void Promise.resolve()
    .then(() => runNotice.start(settings.loaded))
    .catch(() => undefined);
  // Claude Code's usage hook installed by a Kodare that is no longer there (moved, an AppImage renamed, an older
  // install; WB-05, TASK-000003): checked once at start, a warning names the repair, the Claude widget too. Read-only:
  // the check only reads Claude Code's settings file.
  let usageHookMoved = false;
  void Promise.resolve()
    .then(() => ipc.statuslineStatus())
    .then((s) => {
      if (!s.otherPath || s.installed) return;
      usageHookMoved = true;
      notify(USAGE_HOOK_MOVED, "warning");
    })
    .catch(() => undefined);
  // "New version available" (T-INV-27, DEC-000016 `update_notice`: opt-in): while `updates.check` is on, the backend
  // is asked at once and every few hours; it asks kodare.app at most once a day (and reads the setting itself).
  const updateNotice = createUpdateNotice({ check: () => ipc.updateCheck(false) });
  globalSettings.subscribe((now) => {
    if (now.settings) updateNotice.setEnabled(now.settings.updates?.check ?? false);
  });
  globalSettings.subscribe((now) => {
    if (now.settings) setShortcutOverrides(now.settings.keyboard?.shortcuts ?? {});
    if (now.settings) focusReturnStore.setState({ enabled: now.settings.terminal.focusReturn });
    // The editor's tab width (T-INV-61): open editors follow at once.
    const tabWidth = now.settings?.documents?.tabWidth ?? TAB_WIDTH_DEFAULT;
    if (editorPrefsStore.getState().tabWidth !== tabWidth) editorPrefsStore.setState({ tabWidth });
    // What Tab indents with where the file does not tell (TASK-000103): open editors follow at once.
    const indentWith = now.settings?.documents?.indentWith ?? "auto";
    if (editorPrefsStore.getState().indentWith !== indentWith)
      editorPrefsStore.setState({ indentWith });
    // The inline blame's switch (T-INV-35, WA-08): off stops reading the blame at once.
    const inlineBlame = now.settings?.documents?.inlineBlame ?? true;
    if (editorPrefsStore.getState().inlineBlame !== inlineBlame)
      editorPrefsStore.setState({ inlineBlame });
    // Scrolling past the last line (TASK-000097): open editors follow at once.
    const scrollPastEnd = now.settings?.documents?.scrollPastEnd ?? true;
    if (editorPrefsStore.getState().scrollPastEnd !== scrollPastEnd)
      editorPrefsStore.setState({ scrollPastEnd });
    // The Documents window's minimap (TASK-000096): open editors follow at once.
    const minimap = now.settings?.documents?.minimap ?? true;
    if (editorPrefsStore.getState().minimap !== minimap) editorPrefsStore.setState({ minimap });
  });
  // Another `claude` (claude.path changed): asked again at once, not at the next interval.
  globalSettings.subscribe((now, before) => {
    if (now.settings?.claude.path !== before.settings?.claude.path)
      agentSources.forEach((a) => a.restart());
  });
  const agentsSource = (all: boolean): Source<AgentsList> => agentSources[all ? 1 : 0]!;
  // Claude usage (T-M13-03, D-088): the snapshot the statusline hook writes, read while the statusbar shows it.
  const usageSource = createSource<UsageSnapshot | null>({
    fetch: () => ipc.usageRead(),
    interval: 15_000,
    unfocusedInterval: 60_000,
    describe: (e) => toIpcError(e).message,
  });
  usageSource.setFocused(focused);
  // The Claude widget's view of the same snapshot (F14-18): wrapped, so "no snapshot" is data, not "loading".
  const claudeSource = createSource<{ snapshot: UsageSnapshot | null }>({
    fetch: async () => ({ snapshot: await ipc.usageRead() }),
    interval: 15_000,
    unfocusedInterval: 60_000,
    describe: (e) => toIpcError(e).message,
  });
  claudeSource.setFocused(focused);
  // Jira (T-M11-04): one source per project, with the project's site and filters (D-109, D-111), refreshed every
  // project's `jira.refreshMinutes` while shown. A failure answer is thrown, so the issues already shown stay, marked stale
  // (REQ-JIRA-06). Collapsed on screen, every `COLLAPSED_POLL_MS` (at least its interval) so the count stays true
  // (T-INV-45, DEC-000014 `collapsed_poll`).
  const jiraSourceFor = (projectId: string): Source<JiraSearch> =>
    createSource<JiraSearch>({
      fetch: async () => {
        const answer = await ipc.jiraSearch(projectId);
        if (answer.kind === "failed") throw new JiraFailed(answer.error, answer.message);
        return answer;
      },
      interval: () =>
        (settingsOf(projectSettings.getState(), projectId, globalSettings.getState().settings)?.jira
          .refreshMinutes ?? 5) * 60_000,
      backgroundInterval: COLLAPSED_POLL_MS,
      describe: (e) => (e instanceof Error ? e.message : toIpcError(e).message),
    });
  const jiraSourceOf = projectSource("jira");
  /** Every project's Jira list is asked again (a new token, a status change, other settings). */
  const jiraSource = { trigger: () => sessions.forEach((s) => s.sources.jira?.trigger()) };
  // GitHub (T-CHG-13, D-098; H9, D-145): one source per project through the user's `gh`, for the project's own
  // github.com repositories only, every 5 minutes while shown (3 searches + the notifications of each repository per
  // read); a failure keeps the lists shown, marked stale. Collapsed on screen, every `COLLAPSED_POLL_MS` so the count
  // stays true (T-INV-45, DEC-000014 `collapsed_poll`).
  const githubSourceFor = (projectId: string): Source<GithubInbox> =>
    createSource<GithubInbox>({
      fetch: () => ipc.githubInbox(projectId),
      interval: 5 * 60_000,
      unfocusedInterval: 15 * 60_000,
      backgroundInterval: COLLAPSED_POLL_MS,
      describe: (e) => toIpcError(e).message,
    });
  const githubSourceOf = projectSource("github");
  /** Every project's GitHub lists are asked again (a reply or a resolved thread changes them). */
  const githubSource = { trigger: () => sessions.forEach((s) => s.sources.github?.trigger()) };
  /** Project `projectId`'s own sources, made with its session (F-M9-A-03), in the window's focus. */
  const projectSources = (projectId: string, s: ProjectSession): ProjectSources => {
    const made: ProjectSources = {
      git: gitSourceFor(projectId, s),
      activity: activitySourceFor(projectId, s),
      changelog: changelogSourceFor(projectId, s),
      jira: jiraSourceFor(projectId),
      github: githubSourceFor(projectId),
    };
    for (const source of sourcesOf(made)) source.setFocused(focused);
    return made;
  };
  // A status change refreshes the list and every open document of that issue (F-M11-R-03).
  const jiraChanges = new Set<(key: string) => void>();
  const jiraTransitions: TransitionServices & {
    onChanged(listener: (key: string) => void): () => void;
  } = {
    transitions: (key: string) => ipc.jiraTransitions(key, store.getState().activeId),
    transition: (key: string, id: string, to: string) =>
      ipc.jiraTransition(key, id, store.getState().activeId, to),
    notify,
    changed: (key: string) => {
      jiraSource.trigger();
      const active = store.getState().activeId;
      if (active !== null) session(active)?.sources.activity?.trigger();
      jiraChanges.forEach((l) => l(key));
    },
    onChanged: (listener: (key: string) => void) => {
      jiraChanges.add(listener);
      return () => void jiraChanges.delete(listener);
    },
  };
  globalSettings.subscribe((now, before) => {
    if (JSON.stringify(now.settings?.jira) !== JSON.stringify(before.settings?.jira))
      jiraSource.trigger();
  });
  // Each open project's own indentation (TASK-000103) over the global one: its open editors follow at once.
  projectSettings.subscribe((now, before) => {
    if (now.byProject === before.byProject) return;
    for (const [id, entry] of Object.entries(now.byProject))
      if (entry.shared !== undefined) setProjectIndent(id, projectIndentOf(entry.shared));
    for (const id of Object.keys(before.byProject))
      if (!(id in now.byProject)) setProjectIndent(id, null);
  });
  // A project's own Jira site or filter changed (D-109, D-111): that project's list is asked again.
  projectSettings.subscribe((now, before) => {
    for (const [id, entry] of Object.entries(now.byProject)) {
      const was = before.byProject[id]?.settings?.jira;
      if (was && JSON.stringify(entry.settings?.jira) !== JSON.stringify(was))
        session(id)?.sources.jira?.trigger();
    }
  });
  if (typeof window !== "undefined") {
    const setFocus = (now: boolean) => {
      focused = now;
      for (const s of sessions.values())
        for (const source of sourcesOf(s.sources)) source.setFocused(now);
      agentSources.forEach((a) => a.setFocused(now));
      usageSource.setFocused(now);
      claudeSource.setFocused(now);
    };
    window.addEventListener("focus", () => setFocus(true));
    window.addEventListener("blur", () => setFocus(false));
  }

  /** Opens project `projectId`'s session: its documents (restored at once), watch set, settings and worklog. */
  const openSession = (projectId: string, name: string): ProjectSession => {
    // A save is recorded in the Activity (T-M12-01): its source reads again.
    const docsIpc: Pick<Ipc, "fsReadFile" | "fsWriteFile"> = {
      fsReadFile: (...args) => ipc.fsReadFile(...args),
      fsWriteFile: async (...args) => {
        const outcome = await ipc.fsWriteFile(...args);
        if (outcome.kind === "saved") {
          session(projectId)?.sources.activity?.trigger();
          // And the Git status, also where the watcher does not see the file (T-INV-33, WA-02).
          watching.workTreeChanged(projectId);
        }
        return outcome;
      },
    };
    const docs = createDocumentsStore(projectId, docsIpc, notify, {
      onCreated: (path) => session(projectId)?.folderChanges.emit(parentOf(path)),
      // Closing a task document with unsaved edits asks first, like a dirty file (T-TASK-g).
      viewUnsaved: (doc) => {
        const view = viewOf(doc);
        const taskId = view === null ? null : taskOf(view);
        if (taskId === null || !hasTaskEdits(taskEdits.getState(), projectId, taskId)) return null;
        return {
          save: () => saveTaskEdits(projectId, taskId),
          discard: () => taskEdits.getState().discard(projectId, taskId),
        };
      },
      textMode: () => globalSettings.getState().settings?.documents?.defaultMode ?? "view",
      // Whitespace rules on save (T-INV-77): read before every save, so a changed .editorconfig applies at once.
      editorConfig: (path, root) => ipc.fsEditorConfig(projectId, path, ...rootArg(root)),
      // The Documents window takes what is open there, and files by the setting (TASK-000090).
      route: (target) => documentsWindowLink.route(projectId, target),
    });
    const s = createProjectSession(projectId, docs, (s) => projectSources(projectId, s));
    sessions.set(projectId, s);
    // Drafts of its unsaved documents (J12, D-144): written while the setting is on; those of an earlier session are
    // offered once its tabs are restored.
    const keeper = createDraftKeeper({
      projectId,
      docs,
      services: {
        write: (id, draft) => ipc.draftsWrite(id, draft),
        list: (id) => ipc.draftsList(id),
        remove: (id, key) => ipc.draftsDelete(id, key),
      },
      enabled: globalSettings.getState().settings?.documents.keepDrafts ?? false,
      notify,
    });
    draftKeepers.set(projectId, keeper);
    s.onDispose(() => {
      keeper.dispose();
      if (draftKeepers.get(projectId) === keeper) draftKeepers.delete(projectId);
    });
    // File sync (T-M4-04): open tabs read their file again when the watcher reports it.
    s.fileChanges.add((paths) => docs.getState().checkDisk(paths));
    s.aiwsFileChanges.add((paths) => docs.getState().checkDisk(paths, "aiWorkspace"));
    s.onDispose(
      docs.subscribe((now, before) => {
        saveDocuments(s);
        // Work that follows the set of tabs, not every keystroke (F-M4-Q-05): the watch set and the kept view state
        // of closed tabs, also while Documents is hidden (F-T-M4-01-04).
        if (!sameTabSet(now.docs, before.docs)) {
          watching.send(projectId);
          pruneViews(projectId, now.docs);
          // The Documents window opens a document here when it is open here (TASK-000090).
          documentsWindowLink.reportPanel(projectId, now.docs);
        }
        // The Explorer selects the active file's row when it is visible (D-038, F-M3-R-05).
        if (now.activeId !== before.activeId) {
          const active = now.docs.find((d) => d.id === now.activeId);
          // Only the project's files have rows in its tree (an AI-workspace file of the same path is another file).
          s.activeFiles.emit(
            active?.kind === "file" && active.root === "project" ? active.path : null,
          );
        }
        // Recently opened files for Ctrl+P (REQ-NAV-02): every file tab that becomes active, not the restore's.
        if (now.activeId === before.activeId || s.restoreOpening) return;
        const doc = now.docs.find((d) => d.id === now.activeId);
        // Ctrl+P covers the project root only (D-115): an AI-workspace file is not a recent project file.
        if (doc?.kind === "file" && doc.path !== null && doc.root === "project")
          setRecents(s, touchRecent(s.recents, doc.path));
      }),
    );
    watching.send(projectId);
    restoreDocuments({ ipc, store, notify, done: saveDocuments }, s);
    void keeper.offer();
    // Its settings' notices (a broken or partly invalid file) show now, not at its first edit (F-T-M4-05-03).
    settings.checkProject(projectId);
    projectTrust.getState().load(projectId);
    terminalGate.getState().load(projectId);
    decisions.getState().track(projectId);
    tasks.getState().track(projectId);
    // Kodare's files in the project (REQ-INT-07, AC-M8-08): at most one notice; with auto-install on, only files that
    // do not exist are created.
    void checkSetup(projectId);
    void onIntegrationOpen(projectId, {
      ...integration,
      autoInstall: async () =>
        (await ipc.settingsLoad()).settings.integration?.autoInstall ?? false,
      projectName: () => name,
      notify: (text) => notify(text, "info"),
    });
    // Its worklog files where missing (REQ-WLOG-02), only in an AI workspace that exists (D-118): without one, no
    // worklog and no save line; opening never creates it (AC-M5-04). Again when the AI workspace changes (T-M5-06):
    // then the widgets read again (their worklog / changelog under the new root) and the AI workspace's watch set is
    // sent again against the new root.
    trackWorklog(s, {
      ensure: (id) => ipc.worklogEnsure(id),
      notify,
      name,
      changed: () => {
        s.sources.activity?.trigger();
        s.sources.changelog?.trigger();
        s.watch.aiwsSent = AIWS_CHANGED;
        watching.send(projectId);
      },
    });
    return s;
  };
  const syncProjects = (state: ReturnType<typeof store.getState>) => {
    for (const [id, s] of sessions) {
      if (state.projects.some((p) => p.id === id)) continue;
      sessions.delete(id);
      s.dispose();
      forgetProjectSettings(projectSettings, id);
      kodareMdDrafts.getState().forget(id);
      projectTrust.getState().forget(id);
      terminalGate.getState().forget(id);
      decisions.getState().forget(id);
      tasks.getState().forget(id);
      taskEdits.getState().forget(id);
    }
    for (const p of state.projects) if (!sessions.has(p.id)) openSession(p.id, p.name);
  };
  store.subscribe((state, before) => {
    if (state.projects !== before.projects) syncProjects(state);
  });
  syncProjects(store.getState());
  /** The documents store of an open project (a closed one gets a store of its own that nothing keeps). */
  const documentsOf = (projectId: string) =>
    session(projectId)?.docs ?? createDocumentsStore(projectId, ipc, notify);

  /** Closing a project asks about its unsaved documents and running jobs first (AC-M4-11, F-T-M3-07-01). */
  const confirmCloseProject = async (projectId: string): Promise<boolean> => {
    // The Documents window's unsaved documents of the project are asked about here (TASK-000090).
    await documentsWindowLink.takeBack([projectId]);
    const go = await closeFlow.confirm([projectId], { window: false });
    // Saved or discarded: the project's drafts of this session go with it (J12).
    if (go) await draftKeepers.get(projectId)?.discardWritten();
    return go;
  };
  // Ctrl+P (REQ-NAV-01..04): the last file list and the recents per project; reveal requests for the Explorer,
  // kept until its panel listens (it is not mounted while hidden).
  const requestReveal = (projectId: string, path: string) => {
    const s = session(projectId);
    if (!s) return;
    // The tree is on the Files tab: shown for the reveal (REQ-WS-01).
    store.getState().setLeftTab(projectId, "files");
    if (s.reveals.size > 0) s.reveals.emit(path);
    else s.pendingReveal = path;
  };
  const navigation = createNavigation({
    ipc,
    store,
    documents: (projectId) => session(projectId)?.docs,
    notify,
    reveal: (projectId, path) => requestReveal(projectId, path),
    inWindow: (projectId, path) =>
      documentsWindowLink.takes(projectId, { kind: "file", path, options: {} }),
  });
  const quickOpen = {
    last: (projectId: string) => session(projectId)?.fileList ?? null,
    refresh: async (projectId: string) => {
      const s = session(projectId);
      const gen = s ? ++s.refreshes : 0;
      // The Explorer's filter: the global `explorer.showExcluded` (F14-10), not the project.json field no UI sets
      // any more (SET-01).
      const showExcluded = globalSettings.getState().settings?.explorer.showExcluded ?? false;
      const list = await ipc.fsListFiles(projectId, showExcluded);
      // Only the newest refresh of an open project is kept (F-T-M3-12-15).
      if (s && !s.disposed && s.refreshes === gen) s.fileList = list;
      return list;
    },
    recents: (projectId: string) => session(projectId)?.recents ?? [],
    choose(projectId: string, path: string, line: number | null) {
      // Both panels shown, opened at the line, revealed in the tree (REQ-NAV-04, D-038).
      void navigation.openAt(projectId, path, {
        goto: line === null ? undefined : { line },
        reveal: true,
        focus: line === null,
        preview: true,
      });
    },
  };

  // The AI workspace's actions (T-M5-07/08), for the Explorer node and Settings › Project: each asks for the status
  // again afterwards, so the worklog (T-M5-06) and both views follow.
  const aiws = createAiwsServices({
    ipc,
    session,
    refresh: (id) => settings.checkProject(id),
    openSettings: (id) => {
      showDocuments(id);
      documentsOf(id).getState().openView("settings");
    },
    showInFiles: (id) => {
      const status = session(id)?.aiws;
      if (status?.insideRoot && status.wirePath) requestReveal(id, status.wirePath);
      else store.getState().setLeftTab(id, "files");
    },
  });
  const showDocuments = (projectId: string) =>
    store
      .getState()
      .updateLayout(projectId, (l) => (l.documentsVisible ? l : { ...l, documentsVisible: true }));
  // The Tasks widget's and tab's services (T-TASK-d). `openTask` is the one opener of a task: the `task:` document
  // (T-TASK-e) of its project, which becomes the active one (a card of the Tasks window opens it here too).
  const openTaskTab = (projectId: string, taskId: string) => {
    if (!validTaskId(taskId) || !store.getState().projects.some((p) => p.id === projectId)) return;
    if (store.getState().activeId !== projectId) store.getState().activate(projectId);
    showDocuments(projectId);
    documentsOf(projectId).getState().openView(taskViewOf(taskId));
  };
  const tasksServices: TasksWidgetServices = {
    tasks,
    projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name ?? "this project",
    openTask: openTaskTab,
    // The Tasks window with the kanban board (T-TASK-e), on the project.
    openWindow: (projectId) => {
      Promise.resolve()
        .then(() => ipc.tasksWindowOpen(projectId))
        .catch((e: unknown) => notify(`Could not open the Tasks window: ${toIpcError(e).message}`));
    },
    notify,
  };
  // One notice per new pending decision, and auto mode's countdown with Pause (T-M7-05, D-161 (b), D-165); Open
  // makes the decision's project the active one and opens the decision as a Documents tab.
  const openDecisionTab = (projectId: string, decisionId: string) => {
    if (!store.getState().projects.some((p) => p.id === projectId)) return;
    store.getState().activate(projectId);
    showDocuments(projectId);
    documentsOf(projectId).getState().openView(decisionViewOf(decisionId));
  };
  // Settings › Project › Decisions (auto mode; T-INV-48): `keyboard` moves the focus to its heading.
  const openDecisionSettings = (projectId: string, keyboard: boolean) => {
    showDocuments(projectId);
    openSettingsAt(
      (view) => documentsOf(projectId).getState().openView(view),
      projectId,
      DECISION_SETTINGS,
      keyboard,
    );
  };
  // The Decision Inbox window on a project (T-M7-06), on a decision when given (the widget row's menu, T-INV-48).
  const openInboxWindow = (projectId: string, decisionId?: string) => {
    Promise.resolve()
      .then(() => ipc.inboxOpen(projectId, decisionId ?? null))
      .catch((e: unknown) =>
        notify(`Could not open the Decision Inbox window: ${toIpcError(e).message}`),
      );
  };
  // The Decisions widget's and tab's services (T-M7-02, TASK-000052): a decision opens as a Documents tab (D-160),
  // History as the `decision-history` tab (T-M7-03), "Open Inbox window" the Decision Inbox window (T-M7-06).
  const decisionsServices: DecisionsWidgetServices = {
    decisions,
    projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name ?? "this project",
    initialize: async (id) => {
      const status = aiws.current(id);
      if (!status) throw new Error("the AI workspace's status is not known yet");
      await aiws.initialize(id, status.path);
    },
    countdown: countdownOf(decisionAuto),
    openSettings: (id) => {
      showDocuments(id);
      documentsOf(id).getState().openView("settings");
    },
    openHistory: (id) => {
      showDocuments(id);
      documentsOf(id).getState().openView(DECISION_HISTORY_VIEW);
    },
    openInbox: openInboxWindow,
    // The footer's auto mode chip and the row menu's Copy ID (T-INV-48).
    auto: decisionAuto,
    copy: (text) => ipc.clipboardWrite("clipboard", text),
    notify,
  };
  // "Open the next waiting decision" (T-INV-48, WB-26): the active project's first (blocking first), else a hint.
  const openNextDecision = (projectId: string) => {
    const summary = summaryOf(decisions.getState(), projectId);
    const next =
      summary && !summary.unavailable ? waitingAfter(summary.entries, null)[0] : undefined;
    if (next) openDecisionTab(projectId, next.id);
    else notify("No decision is waiting for you in this project.", "info");
  };
  const decisionNotices = createDecisionNotices(decisions, decisionAuto, {
    open: openDecisionTab,
    // And on the desktop while no Kodare window has the focus (D-187 as approved; the backend checks the focus).
    fresh: (n) => {
      const s = store.getState();
      const project =
        n.projectId !== s.activeId
          ? (s.projects.find((p) => p.id === n.projectId)?.name ?? null)
          : null;
      Promise.resolve()
        .then(() =>
          ipc.decisionDesktopNotify({
            projectId: n.projectId,
            decisionId: n.decisionId,
            title: n.title,
            blocking: n.blocking,
            project,
          }),
        )
        .catch(() => undefined);
    },
  });
  const documents: DocumentsHostValue = {
    ipc,
    notify,
    formatJs,
    editorConfig: (projectId, path, root) => ipc.fsEditorConfig(projectId, path, ...rootArg(root)),
    storeFor: documentsOf,
    drafts: (projectId) => draftKeepers.get(projectId)?.store,
    // The Documents window (TASK-000090): its button beside New file, and "Move to window" in a tab's menu.
    openWindow: () => documentsWindowLink.open(),
    // "Open folder in terminal" in the notice of a file too large to show whole (TASK-000098).
    openInTerminal: (projectId, folder) => ipc.terminalCd(projectId, folder),
    otherPlace: {
      label: "Move to window",
      move: (projectId, id) => void documentsWindowLink.moveToWindow(projectId, id),
    },
    // Editor states live in the view-state registry next to the rest of the tab's view state (F-M4-A-03).
    editorsFor: (projectId) => viewsOf(projectId).editors,
    explorerFolder: (projectId) => session(projectId)?.explorerFolder ?? "",
    gitChanges: (projectId, listener) => session(projectId)?.gitChanges.add(listener) ?? (() => {}),
    trust: projectTrust,
    decisions,
    decisionAnswering,
    tasks,
    jira: {
      // The issue is read and commented on with the Jira site of the document's own project (D-111, S-C3).
      issue: (key, projectId) => ipc.jiraIssue(key, projectId),
      // A posted comment is recorded in the project's Activity (T-INV-54): its source reads again.
      comment: (key, body, projectId) =>
        ipc
          .jiraComment(key, body, projectId)
          .finally(() => session(projectId)?.sources.activity?.trigger()),
      commentPreview: (body) => ipc.jiraCommentPreview(body),
      // "Load older comments" (T-INV-41, WA-24): a read with the document's project's site.
      comments: (key, startAt, projectId) => ipc.jiraComments(key, startAt, projectId),
      copy: (text) => ipc.clipboardWrite("clipboard", text),
      openUrl: (url) => ipc.openUrl(url),
      // Not set up or a refused token: Settings › Project › Jira (T-INV-38, WA-29).
      openSettings: (projectId, keyboard) =>
        openSettingsAt(
          (view) => documentsOf(projectId).getState().openView(view),
          projectId,
          JIRA_SETTINGS,
          keyboard,
        ),
      ...jiraTransitions,
    },
    github: {
      pr: (projectId, repo, number) => ipc.githubPr(projectId, repo, number),
      // A reply or a resolved thread changes what the widget lists (notifications, review requests), and is recorded
      // in the document's project's Activity (T-INV-54).
      reply: (thread, body, on) =>
        ipc.githubReply(thread, body, on).finally(() => {
          githubSource.trigger();
          session(on.project)?.sources.activity?.trigger();
        }),
      resolve: (thread, resolved, on) =>
        ipc.githubResolve(thread, resolved, on).finally(() => {
          githubSource.trigger();
          session(on.project)?.sources.activity?.trigger();
        }),
      // A conversation comment (T-INV-40) is recorded like a reply (`github.commented`, D-240).
      comment: (subject, body, on) =>
        ipc.githubComment(subject, body, on).finally(() => {
          githubSource.trigger();
          session(on.project)?.sources.activity?.trigger();
        }),
      openUrl: (url) => ipc.openUrl(url),
      copy: (text) => ipc.clipboardWrite("clipboard", text),
      notify,
    },
    settingsView: {
      store: globalSettings,
      project: {
        store: projectSettings,
        name: (id) => store.getState().projects.find((p) => p.id === id)?.name ?? id,
        // The project's KODARE.md (D-107), through the documents' read and save (baseline, backups).
        kodareMd: kodareMdDrafts,
        // DEC-000040 `kodare_md`: the text itself is edited in Documents.
        openKodareMd: async (id) => {
          await navigation.openAt(id, (await pathsOf(id)).kodareMd, { focus: true });
        },
        claudeMd,
        integration,
        trust: projectTrust,
        aiws,
        decisionAuto,
        // The project's file is read again at once (also without a watcher), so the next write has its baseline.
        write: async (id, patch, baseline) => {
          try {
            await ipc.settingsWriteProject(id, patch, baseline);
          } finally {
            await settings.checkProject(id);
            // Other repositories ticked for the GitHub widget (TASK-000031): its lists are asked again at once.
            if (patch.some((p) => p.key === "workspace.github.repos"))
              session(id)?.sources.github?.trigger();
          }
        },
        // TASK-000031: the github.com repositories under the project, for the GitHub widget's checkboxes.
        githubRepositories: (id) => ipc.githubRepositories(id),
        // Q2 (D-147): the user's "Move to config.json" and "Change .gitignore"; the files are read again either way.
        share: async (id, keys, baseline) => {
          try {
            await ipc.settingsShareProject(id, keys, baseline);
          } finally {
            await settings.checkProject(id);
          }
        },
        gitignoreShare: async (id, current) => {
          try {
            await ipc.projectGitignoreShare(id, current);
          } finally {
            await settings.checkProject(id);
          }
        },
        // TASK-000078: the Kodare layout's sharing per folder.
        layoutShare: async (id, shared, current) => {
          try {
            await ipc.projectLayoutShare(id, shared, current);
          } finally {
            await settings.checkProject(id);
          }
        },
      },
      claude: { info: () => ipc.claudeInfo(), test: () => ipc.claudeTest() },
      // TASK-000112: which Advanced groups are open, kept in the project's project.json.
      advanced: {
        open: (projectId) => {
          const p = store.getState().projects.find((x) => x.id === projectId);
          return p ? settingsAdvancedOf(p.state) : [];
        },
        set: (projectId, tab, open) => store.getState().setSettingsAdvanced(projectId, tab, open),
      },
      jiraTest: (projectId) => ipc.jiraTest(projectId),
      usage: {
        status: () => ipc.statuslineStatus(),
        install: (version) => ipc.statuslineInstall(version),
        uninstall: (version) => ipc.statuslineUninstall(version),
      },
      // TASK-000072: the initialization prompt's source (bundled or the user's copy in the config folder).
      initPrompt: {
        status: () => ipc.initPromptStatus(),
        customize: () => ipc.initPromptCustomize(),
        reset: () => ipc.initPromptReset(),
        reveal: () => ipc.initPromptReveal(),
        copy: (text) => ipc.clipboardWrite("clipboard", text),
        // TASK-000076 (AC-M8-10): the copy opens in Documents of the shown project, under Kodare's prompts folder.
        open: () => {
          const id = store.getState().activeId;
          if (id === null) return;
          showDocuments(id);
          documentsOf(id).getState().open("workspace-init.md", { root: "prompts", preview: false });
        },
      },
      // A new or removed token, a confirmed site: the Jira list is asked again (F-M11-R-05, J4).
      jiraToken: {
        status: (projectId) => ipc.jiraTokenStatus(projectId),
        set: (token, host, projectId) =>
          ipc.jiraTokenSet(token, host, projectId).finally(() => jiraSource.trigger()),
        remove: (projectId) => ipc.jiraTokenDelete(projectId).finally(() => jiraSource.trigger()),
        confirmSite: (host, projectId) =>
          ipc.jiraSiteConfirm(projectId, host).finally(() => jiraSource.trigger()),
      },
      openUrl: (url) => ipc.openUrl(url),
      // SET-05: where the settings files are; a project's file opens in Documents.
      files: {
        list: (projectId) => ipc.settingsFiles(projectId),
        reveal: (which, projectId) => ipc.settingsReveal(which, projectId),
        copy: (text) => ipc.clipboardWrite("clipboard", text),
        open: async (projectId, path) => {
          await navigation.openAt(projectId, path, { focus: true });
        },
      },
      write: writeGlobalSettings,
    },
  };

  // An Explorer rename, move or trash is recorded in the project's Activity (T-INV-54): its source reads again. The
  // other commands are `ipc`'s own (looked up through the prototype, so a later change to `ipc` is seen).
  const readActivity = (projectId: string) => session(projectId)?.sources.activity?.trigger();
  const fsRename: Ipc["fsRename"] = (id, ...rest) =>
    ipc.fsRename(id, ...rest).finally(() => readActivity(id));
  const fsMove: Ipc["fsMove"] = (id, ...rest) =>
    ipc.fsMove(id, ...rest).finally(() => readActivity(id));
  const fsTrash: Ipc["fsTrash"] = (id, ...rest) =>
    ipc.fsTrash(id, ...rest).finally(() => readActivity(id));
  const explorerIpc: Ipc = Object.assign(Object.create(ipc) as Ipc, { fsRename, fsMove, fsTrash });

  const explorer: ExplorerServices = {
    ipc: explorerIpc,
    changes,
    aiwsChanges: {
      subscribe: (projectId, listener) =>
        session(projectId)?.aiwsFolderChanges.add(listener) ?? (() => {}),
    },
    aiws,
    // The repository's worktrees (T-UX-02): read again on the Git source's triggers (`.git/worktrees` included).
    worktrees: {
      list: (projectId) => ipc.gitWorktrees(projectId),
      changes: (projectId, listener) => session(projectId)?.gitChanges.add(listener) ?? (() => {}),
      reveal: (projectId, worktree, path) => ipc.gitWorktreeReveal(projectId, worktree, path),
      openProject: (path) => void store.getState().open(path),
    },
    drops: {
      subscribe(listener) {
        dropListeners.add(listener);
        return () => void dropListeners.delete(listener);
      },
    },
    notify,
    activeFiles: {
      subscribe: (projectId, listener) =>
        session(projectId)?.activeFiles.add(listener) ?? (() => {}),
    },
    reveals: {
      subscribe(projectId, listener) {
        const s = session(projectId);
        if (!s) return () => {};
        const remove = s.reveals.add(listener);
        if (s.pendingReveal !== null) {
          const pending = s.pendingReveal;
          s.pendingReveal = null;
          listener(pending);
        }
        return remove;
      },
    },
    selected(projectId, path, isDir) {
      const s = session(projectId);
      if (s) s.explorerFolder = path === null ? null : isDir ? path : parentOf(path);
    },
    openFile(projectId, path, options) {
      showDocumentsFor(projectId, {
        kind: "file",
        path,
        options: options?.root === undefined ? {} : { root: options.root },
      });
      documentsOf(projectId)
        .getState()
        .open(path, {
          ...(options?.preview === undefined ? {} : { preview: options.preview }),
          ...(options?.root === undefined || options.root === "project"
            ? {}
            : { root: options.root }),
        });
    },
    // The Explorer's "Show Git history" (T-INV-36).
    openHistory(projectId, path) {
      showDocumentsFor(projectId, { kind: "view", view: gitHistoryView(path) });
      documentsOf(projectId).getState().openView(gitHistoryView(path));
    },
    pathMoved: (projectId, from, to, root = "project") => {
      // Reported after an async rename: the project may have closed meanwhile (F-M3-Q-03).
      const s = session(projectId);
      if (!s) return;
      s.docs.getState().pathMoved(from, to, root);
      // Recents follow renames and moves (F-T-M3-12-15); they are the project's files only (D-115).
      if (root === "project") setRecents(s, movePaths(s.recents, from, to));
    },
    // A search looks in the unsaved text of the project's open files (T-INV-65, DOC-29), with keystrokes the editors
    // still hold.
    unsavedTexts(projectId) {
      const docs = session(projectId)?.docs;
      if (!docs) return [];
      docs.getState().flushEdits();
      return docs
        .getState()
        .docs.filter(
          (d) =>
            d.kind === "file" &&
            d.root === "project" &&
            d.path !== null &&
            isDirty(d) &&
            isEditableText(d),
        )
        .map((d) => ({ path: d.path!, text: currentText(d) }));
    },
    // F5 in the Explorer re-checks the open documents too (T-INV-65, DOC-28).
    recheckDocuments: (projectId) => void session(projectId)?.docs.getState().recheck(),
    openHit: (projectId, hit) =>
      // A changed file opens with the line and range clamped (CodeView); the Explorer reveals it itself (D-045).
      navigation.openAt(projectId, hit.path, {
        goto: { line: hit.line, range: hit.column },
        preview: true,
      }),
  };

  return {
    store,
    persistence,
    activity,
    terminalSettings,
    globalSettings,
    projectSettings,
    workspace: {
      setup,
      widgets: [
        // The project's own decisions (T-M7-02, AC-M7-12); a decision opens as a Documents tab (D-160), History as
        // the `decision-history` tab (T-M7-03), "Open Inbox window" the Decision Inbox window on the project (T-M7-06).
        decisionsWidget(decisionsServices),
        // The project's own tasks (T-TASK-d): the widget here, the full list in the Tasks tab (`tasks.tab` below).
        tasksWidget(tasksServices),
        // T-INV-36: its unpushed commits and stashes copy a hash or subject from their menu. T-INV-35: a changed
        // path's menu opens the file to work on, shows it in the Explorer and copies its path.
        gitWidget(gitSource, {
          copy: (text) => ipc.clipboardWrite("clipboard", text),
          notify,
          openFile: (projectId, path) => {
            showDocumentsFor(projectId, { kind: "file", path, options: {} });
            const textMode = globalSettings.getState().settings?.documents?.defaultMode ?? "view";
            // Its usual mode, also when its diff tab is open (one tab per file: it leaves Diff).
            documentsOf(projectId)
              .getState()
              .open(path, { mode: defaultMode(path, textMode), preview: false });
          },
          reveal: (projectId, path) => requestReveal(projectId, path),
          rootOf: (projectId) =>
            store.getState().projects.find((p) => p.id === projectId)?.root ?? null,
        }),
        // A row offers open and copy actions above its status changes (T-INV-41, WA-27).
        jiraWidget(jiraSourceOf, jiraTransitions, {
          copy: (text) => ipc.clipboardWrite("clipboard", text),
          openUrl: (url) => ipc.openUrl(url),
          notify,
        }),
        githubWidget(githubSourceOf, {
          openUrl: (url) => ipc.openUrl(url),
          notify,
          copy: (text) => ipc.clipboardWrite("clipboard", text),
          // T-INV-39: on the user's click only, one request each, never sent again.
          markRead: (threads) => ipc.githubMarkRead(threads),
          markAllRead: (id, repos) => ipc.githubMarkAllRead(id, repos),
          projectSettings,
        }),
        activityWidget(activitySource, {
          // The source choice is kept in the project's project.json (T-INV-54, WB-17).
          choice: {
            get: (id) =>
              store.getState().projects.find((p) => p.id === id)?.state.workspace?.activityShown,
            set: (id, shown) =>
              store.getState().setActivityShown(id, shown === "all" ? null : shown),
            subscribe: (listener) => store.subscribe(listener),
          },
          copy: (text) => ipc.clipboardWrite("clipboard", text),
          notify,
        }),
        changelogWidget(changelogSource, {
          release: changelogRelease,
          copy: (text) => ipc.clipboardWrite("clipboard", text),
          openUrl: (url) => ipc.openUrl(url),
          notify,
        }),
        agentsWidget({
          source: agentsSource,
          rootOf: (id) => store.getState().projects.find((p) => p.id === id)?.root ?? null,
          hooks: claudeHooks,
          settings: globalSettings,
          projectSettings,
          copy: (text) => ipc.clipboardWrite("clipboard", text),
          notify,
          openSettings: (projectId, keyboard) => {
            showDocuments(projectId);
            documentsOf(projectId).getState().openView("settings");
            requestSettingsTab(projectId, "global", { id: "settings-claude", focus: keyboard });
          },
        }),
        claudeWidget({
          snapshot: claudeSource,
          send: (projectId, line, signal) => claudeWorklog.send(projectId, line, signal),
          settings: globalSettings,
          hookStatus: (projectId) => claudeWorklog.hookStatus(projectId),
          running: (projectId) => claudeWorklog.claudeRunning(projectId),
          usageHookMoved: () => usageHookMoved,
          claudeVersion: () => ipc.claudeInfo().then((i) => i.version),
          focusTerminal: (projectId) => void focusTerminal(projectId, "claude"),
        }),
      ],
      settings: globalSettings,
      projectSettings,
      // The widget header menu's Hide and Move (T-INV-52): the project's list in its own settings, against the file
      // as last read; the file is read again either way, and a refusal is said.
      writeWidgets: async (projectId, widgets) => {
        try {
          await ipc.settingsWriteProject(
            projectId,
            [{ key: "workspace.widgets", value: widgets }],
            projectSettings.getState().byProject[projectId]?.version ?? null,
          );
        } catch (e) {
          notify(`Could not save the widget choices: ${toIpcError(e).message}`, "error");
        } finally {
          await settings.checkProject(projectId);
        }
      },
      decisions,
      decisionsTab: decisionsTab(decisionsServices),
      tasks: { store: tasks, tab: tasksTab(tasksServices) },
      openFile: (projectId, path) => explorer.openFile(projectId, path, { preview: true }),
      // A changed file from the Git widget: its diff (F14-12); a double click keeps the tab (T-INV-35, WA-13).
      openDiff: (projectId, path, options) => {
        showDocumentsFor(projectId, { kind: "file", path, options: {} });
        documentsOf(projectId).getState().open(path, { mode: "diff", preview: !options?.keep });
      },
      openView: (projectId, view) => {
        showDocumentsFor(projectId, { kind: "view", view });
        documentsOf(projectId).getState().openView(view);
      },
    },
    sources: {
      git: gitSource,
      agents: agentsSource,
      activity: activitySource,
      changelog: changelogSource,
      jiraTransitions,
    },
    renderTerminal,
    explorer,
    documents,
    services: {
      ...native,
      adjustFontSize: (step) => fontSize.adjust(step),
      adjustZoom: (step) => void zoom.adjust(step),
      newDocument: (projectId) => documentsOf(projectId).getState().newUntitled(),
      // The command palette's document commands (T-INV-64): Documents is shown first, unless only saving.
      documentCommand: (projectId, action) => {
        if (action !== "saveAllDocuments" && action !== "saveDocument") showDocuments(projectId);
        const docs = documentsOf(projectId);
        const switched = runDocumentCommand(docs, action);
        if (switched !== null) docs.getState().requestFocus(switched);
      },
      quickOpen,
      confirmCloseProject,
      gitSource,
      agentsSource,
      usageSource,
      decisions,
      decisionNotices,
      runNotice: runNotice.store,
      claudeWaiting,
      claudeHooks,
      updateNotice: updateNotice.store,
      checkUpdates: () => ipc.updateCheck(true),
      openSettings: (projectId) => {
        showDocuments(projectId);
        documentsOf(projectId).getState().openView("settings");
      },
      // With no folder open, Ctrl+, and the start screen show the global settings (T-INV-76, SET-06).
      globalSettings: documents.settingsView && { ...documents.settingsView, project: undefined },
      // The setup guide (TASK-000087): offered at a first start, run again from the start screen and Settings.
      guide: documents.settingsView && {
        settings: { ...documents.settingsView, project: undefined },
        jiraTokenSet: (token, host) => ipc.jiraTokenSet(token, host),
        done: () => ipc.guideDone(),
        offered: () => ipc.guideStatus(),
      },
      openNextDecision,
      openDecisionInbox: (projectId) => openInboxWindow(projectId),
      openDocumentsWindow: () => documentsWindowLink.open(),
      openUrl: (url) =>
        ipc.openUrl(url).catch((e) => notify(`Could not open ${url}: ${toIpcError(e).message}`)),
      // T-INV-57: the start screen's recent folders, a project tab's Copy path.
      recentProjects: () => ipc.recentProjects(),
      copyText: (text) => ipc.clipboardWrite("clipboard", text),
      diagnostics: {
        report: () =>
          ipc.diagnosticsReport(`${fullVersion(APP_BUILD)} (${buildSummary(APP_BUILD)})`),
        copy: (text) => ipc.clipboardWrite("clipboard", text),
      },
    },
    onBeforeClose: (flush) => void beforeClose.push(flush),
    closeRequested,
    closeFlow,
    ready: Promise.all([settings.loaded, restored]).then(() => undefined),
  };
}
