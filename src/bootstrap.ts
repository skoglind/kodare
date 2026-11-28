// Composition root (F-M2-A-06): creates the stores and services and starts the app's side effects in a fixed order.
// Kept free of React rendering so it is tested with a fake IPC (src/bootstrap.test.ts); main.tsx only renders.
// Per-project state lives in one session per open project (src/session/, T-M9-00): watching, settings reload and
// the documents restore are modules of their own.
import { setShortcutOverrides } from "./ui/shortcuts";
import { DECISION_HISTORY_VIEW, decisionViewOf, sameTabSet } from "./state/documents";
import { formatJs } from "./ui/documents/format/formatter";
import type { AppServices } from "./App";
import type { Ipc } from "./ipc/commands";
import { toIpcError } from "./ipc/errors";
import { APP_BUILD, buildSummary, fullVersion } from "./appBuild";
import { createCloseFlow, type CloseFlow } from "./state/closeFlow";
import { createKodareMdDrafts, isUnsaved, KODARE_MD_DRAFT_ID } from "./state/kodareMdDrafts";
import { createActivityStore, linkActivity, type ActivityStoreApi } from "./state/activity";
import { restoreThenListen } from "./state/cli";
import { createPersistentStore, type Persistence } from "./state/persistence";
import type { ProjectStoreApi } from "./state/projectStore";
import type { DropMessage } from "./ipc/types";
import type { RenderTerminal } from "./terminal/TerminalHost";
import { createDocumentsStore } from "./state/documentsStore";
import { createDraftKeeper, type DraftKeeper } from "./state/drafts";
import { movePaths, parentOf } from "./state/explorer";
import { createNavigation } from "./state/navigation";
import { touchRecent } from "./state/quickOpen";
import { savedDocuments } from "./state/restore";
import type { DocumentsHostValue } from "./ui/documents/DocumentsHost";
import { pruneViews, resetPageRuns, viewsOf } from "./ui/documents/viewState";
import { createProjectTrust } from "./state/projectTrust";
import { createDecisionsStore, entryOf } from "./state/decisions";
import { createAiwsServices } from "./session/aiwsActions";
import { createStatusPoller } from "./terminal/statusPoller";
import { createClaudeWorklog } from "./terminal/claudeWorklog";
import type { ExplorerServices, FolderChanges } from "./ui/explorer/ExplorerHost";
import {
  createFontSizeControl,
  createTerminalHost,
  createTerminalSettings,
  type TerminalSettingsStore,
} from "./terminal/liveTerminals";
import { createProjectSession, type ProjectSession } from "./session/projectSession";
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
import { claudeWidget } from "./widgets/claude/ClaudeWidget";
import { jiraWidget } from "./widgets/jira/JiraWidget";
import { githubWidget } from "./widgets/github/GithubWidget";
import type { TransitionServices } from "./widgets/jira/useTransitions";
import { activityWidget } from "./widgets/activity/ActivityWidget";
import { changelogWidget } from "./widgets/changelog/ChangelogWidget";
import { decisionsWidget } from "./widgets/decisions/DecisionsWidget";
import { countdownOf } from "./widgets/decisions/countdown";
import { createDecisionAuto } from "./state/decisionAuto";
import { createDecisionNotices } from "./state/decisionNotices";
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
  UsageSnapshot,
} from "./ipc/types";
import type { WorkspaceServices } from "./widgets/WorkspaceHost";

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
  const notify = (text: string) => store.getState().notify(text);

  // One session per open project (T-M9-00): created when the project opens, disposed once when it closes.
  const sessions = new Map<string, ProjectSession>();
  const session = (projectId: string) => sessions.get(projectId);
  /** Each open project's drafts of unsaved documents (J12, D-144). */
  const draftKeepers = new Map<string, DraftKeeper>();
  const allSessions = () => sessions.values();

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
  const terminalStatus = createStatusPoller(ipc);
  // The rolling worklog (T-M4-15, REQ-WLOG-02, -04): each project's worklog folder with its root (T-M5-06), created
  // when the project opens in an AI workspace that exists (D-118; null while that runs, undefined when it failed,
  // there is none or the write gate refused it, H9: then Claude gets no save line). The resume line is Claude Code's
  // first prompt, given by the backend when it starts Claude (D-069).
  const claudeWorklog = createClaudeWorklog({
    worklog: (projectId) => session(projectId)?.worklog,
    fingerprint: (projectId, file) =>
      ipc.fsStat(projectId, file.path, file.root).then(
        (s) => `${s.mtimeNs}:${s.size}`,
        () => null,
      ),
  });
  const renderTerminal = createTerminalHost(
    ipc,
    terminalSettings,
    notify,
    {
      setCwd: (id, role, cwd) => store.getState().setTerminalCwd(id, role, cwd),
      activity,
      isActive: (id) => store.getState().activeId === id,
    },
    terminalStatus,
    claudeWorklog,
  );

  // The KODARE.md text in Settings (D-107), through the documents' read and save (baseline, backups); one draft per
  // project, kept across Settings tab switches and asked about when the project or the window closes (RV-03).
  const kodareMdDrafts = createKodareMdDrafts({
    read: async (id) => {
      try {
        const file = await ipc.fsReadFile(id, "KODARE.md", true);
        if (file.kind !== "text") throw new Error("KODARE.md is not a text file");
        return { text: file.text, baseline: file.baseline };
      } catch (e) {
        if (toIpcError(e).kind === "NotFound") return null;
        throw e;
      }
    },
    write: (id, text, baseline) => ipc.fsWriteFile(id, "KODARE.md", text, baseline, false),
  });

  // Each open project's decisions (T-M7-01, D-176): one channel for every project, subscribed once per page load;
  // a project's summary is listed when it opens and dropped when it closes. A channel that cannot be set up is the
  // store's `live` state (the summaries still load; the widget says they do not follow changes).
  const decisions = createDecisionsStore({
    listen: (onUpdate) => ipc.decisionsListen(onUpdate),
    list: (id) => ipc.decisionsList(id),
    show: (id, decisionId) => ipc.decisionShow(id, decisionId),
  });
  void decisions.getState().start();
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
  // The Decision Inbox window (T-M7-06) follows the project tabs: the open projects and the active one, on change.
  syncInboxProjects(store, (projects, active) => ipc.inboxSync(projects, active));
  // Its unsent answers (named in the close question) and its file links, opened here in Documents (T-M7-07).
  const inboxLink = createInboxLink({
    listen: (onEvent) => ipc.inboxMainListen(onEvent),
    openFile: (projectId, path, line) => {
      if (!store.getState().projects.some((p) => p.id === projectId)) return;
      store.getState().activate(projectId);
      showDocuments(projectId);
      documentsOf(projectId)
        .getState()
        .open(path, line !== null ? { goto: { line } } : { preview: true });
    },
    // A clicked desktop notification (D-187): the backend brought the window to the front.
    openDecision: (projectId, decisionId) => openDecisionTab(projectId, decisionId),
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

  // Close questions (T-M4-06): unsaved documents (and the KODARE.md text, RV-03; unsent decision answers here and in
  // the Inbox window, T-M7-07), then running jobs, then — once confirmed — Claude's status (T-SAFE-01), for the window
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
  const closeFlow = createCloseFlow({
    projects: () => store.getState().projects,
    documents: (projectId) => session(projectId)?.docs,
    other: (projectId) => [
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
              },
            },
          ]
        : []),
    ],
    show: (projectId, docId) => {
      store.getState().activate(projectId);
      showDocuments(projectId);
      session(projectId)?.docs.getState().activate(docId);
    },
    terminals: (projectIds) => terminalStatus.check(projectIds),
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
  const beforeClose: (() => Promise<void>)[] = [() => fontSize.flush()];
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
    await Promise.all([
      ...[...draftKeepers.values()].map((k) => k.flush()),
      ...beforeClose.map((flush) => flush().catch(() => undefined)),
    ]);
    await persistence.closeRequested();
  };
  ipc
    .windowCloseListen(
      (reason) => void (reason === "sessionEnd" ? sessionEnded() : closeRequested()),
    )
    .catch((e) => notify(`Pending changes may be lost on close: ${toIpcError(e).message}`));

  const restored = restoreThenListen(store, persistence, ipc);

  // Explorer (M3). Native drops arrive on one channel and go to whichever tree subscribes (the active project's).
  const dropListeners = new Set<(m: DropMessage) => void>();
  ipc
    .dropListen((m) => {
      // No tree takes drops (no project open, Explorer hidden): the token is discarded at once (F-T-M3-03-04).
      if (dropListeners.size === 0 && typeof m === "object" && "drop" in m) {
        void ipc.dropDiscard(m.drop.token).catch(() => undefined);
        notify("To copy files into the project, drop them onto a folder in the Explorer.");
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

  // Sources (T-M9-02, -03): one per project and kind, shared by the widgets and the statusbar; their intervals follow
  // the window's focus.
  let focused = typeof document === "undefined" || document.hasFocus();
  const gitSource = (projectId: string): Source<GitStatus> | null => {
    const s = session(projectId);
    if (!s) return null;
    if (!s.git) {
      const git = createSource<GitStatus>({
        fetch: () => ipc.gitStatus(projectId),
        // Changes come from the watcher; the interval catches what it cannot see (REQ-GIT-04).
        interval: 30_000,
        unfocusedInterval: 120_000,
        describe: (e) => toIpcError(e).message,
      });
      git.setFocused(focused);
      s.git = git;
      s.gitChanges.add(() => git.trigger());
    }
    return s.git;
  };
  // Activity (T-M12-02): one source per project, read again when Git changes, a document is saved, a Jira issue
  // moves or the live sessions change (the backend recorded an observation), and every minute while shown.
  const activitySource = (projectId: string): Source<ActivityView> | null => {
    const s = session(projectId);
    if (!s) return null;
    if (!s.activity) {
      const activity = createSource<ActivityView>({
        fetch: () => ipc.activityRead(projectId),
        interval: 60_000,
        unfocusedInterval: 240_000,
        describe: (e) => toIpcError(e).message,
      });
      activity.setFocused(focused);
      s.activity = activity;
      s.gitChanges.add(() => activity.trigger());
    }
    return s.activity;
  };
  // Changelog (T-M12-03): one source per project, read again when Git changes and every two minutes while shown.
  const changelogSource = (projectId: string): Source<ChangelogView> | null => {
    const s = session(projectId);
    if (!s) return null;
    if (!s.changelog) {
      const changelog = createSource<ChangelogView>({
        fetch: () => ipc.changelogRead(projectId),
        interval: 120_000,
        unfocusedInterval: 480_000,
        describe: (e) => toIpcError(e).message,
      });
      changelog.setFocused(focused);
      s.changelog = changelog;
      s.gitChanges.add(() => changelog.trigger());
    }
    return s.changelog;
  };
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
    for (const s of sessions.values()) s.activity?.trigger();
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
  globalSettings.subscribe((now) => {
    if (now.settings) setShortcutOverrides(now.settings.keyboard?.shortcuts ?? {});
  });
  // Another `claude` (claude.path changed): asked again at once, not at the next interval.
  globalSettings.subscribe((now, before) => {
    if (now.settings?.claude.path !== before.settings?.claude.path)
      agentSources.forEach((a) => a.trigger());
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
  // (REQ-JIRA-06).
  const jiraSourceOf = (projectId: string): Source<JiraSearch> | null => {
    const s = session(projectId);
    if (!s) return null;
    if (!s.jira) {
      const jira = createSource<JiraSearch>({
        fetch: async () => {
          const answer = await ipc.jiraSearch(projectId);
          if (answer.kind === "failed") throw new Error(answer.message);
          return answer;
        },
        interval: () =>
          (settingsOf(projectSettings.getState(), projectId, globalSettings.getState().settings)
            ?.jira.refreshMinutes ?? 5) * 60_000,
        describe: (e) => (e instanceof Error ? e.message : toIpcError(e).message),
      });
      jira.setFocused(focused);
      s.jira = jira;
    }
    return s.jira;
  };
  /** Every project's Jira list is asked again (a new token, a status change, other settings). */
  const jiraSource = { trigger: () => sessions.forEach((s) => s.jira?.trigger()) };
  // GitHub (T-CHG-13, D-098; H9, D-145): one source per project through the user's `gh`, for the project's own
  // github.com repositories only, every 5 minutes while shown (3 searches + the notifications of each repository per
  // read); a failure keeps the lists shown, marked stale.
  const githubSourceOf = (projectId: string): Source<GithubInbox> | null => {
    const s = session(projectId);
    if (!s) return null;
    if (!s.github) {
      const github = createSource<GithubInbox>({
        fetch: () => ipc.githubInbox(projectId),
        interval: 5 * 60_000,
        unfocusedInterval: 15 * 60_000,
        describe: (e) => toIpcError(e).message,
      });
      github.setFocused(focused);
      s.github = github;
    }
    return s.github;
  };
  /** Every project's GitHub lists are asked again (a reply or a resolved thread changes them). */
  const githubSource = { trigger: () => sessions.forEach((s) => s.github?.trigger()) };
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
      if (active !== null) session(active)?.activity?.trigger();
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
  // A project's own Jira site or filter changed (D-109, D-111): that project's list is asked again.
  projectSettings.subscribe((now, before) => {
    for (const [id, entry] of Object.entries(now.byProject)) {
      const was = before.byProject[id]?.settings?.jira;
      if (was && JSON.stringify(entry.settings?.jira) !== JSON.stringify(was))
        session(id)?.jira?.trigger();
    }
  });
  if (typeof window !== "undefined") {
    const setFocus = (now: boolean) => {
      focused = now;
      for (const s of sessions.values()) {
        s.git?.setFocused(now);
        s.activity?.setFocused(now);
        s.changelog?.setFocused(now);
      }
      agentSources.forEach((a) => a.setFocused(now));
      usageSource.setFocused(now);
      claudeSource.setFocused(now);
      for (const s of sessions.values()) s.jira?.setFocused(now);
      for (const s of sessions.values()) s.github?.setFocused(now);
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
        if (outcome.kind === "saved") session(projectId)?.activity?.trigger();
        return outcome;
      },
    };
    const docs = createDocumentsStore(projectId, docsIpc, notify, {
      onCreated: (path) => session(projectId)?.folderChanges.emit(parentOf(path)),
    });
    const s = createProjectSession(projectId, docs);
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
    decisions.getState().track(projectId);
    // Its worklog files where missing (REQ-WLOG-02), only in an AI workspace that exists (D-118): without one, no
    // worklog and no save line; opening never creates it (AC-M5-04). Again when the AI workspace changes (T-M5-06):
    // then the widgets read again (their worklog / changelog under the new root) and the AI workspace's watch set is
    // sent again against the new root.
    trackWorklog(s, {
      ensure: (id) => ipc.worklogEnsure(id),
      notify,
      name,
      changed: () => {
        s.activity?.trigger();
        s.changelog?.trigger();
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
      decisions.getState().forget(id);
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
  });
  const quickOpen = {
    last: (projectId: string) => session(projectId)?.fileList ?? null,
    refresh: async (projectId: string) => {
      const project = store.getState().projects.find((p) => p.id === projectId);
      const s = session(projectId);
      const gen = s ? ++s.refreshes : 0;
      const list = await ipc.fsListFiles(projectId, project?.state.explorer.showExcluded ?? false);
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
  // One notice per new pending decision, and auto mode's countdown with Pause (T-M7-05, D-161 (b), D-165); Open
  // makes the decision's project the active one and opens the decision as a Documents tab.
  const openDecisionTab = (projectId: string, decisionId: string) => {
    if (!store.getState().projects.some((p) => p.id === projectId)) return;
    store.getState().activate(projectId);
    showDocuments(projectId);
    documentsOf(projectId).getState().openView(decisionViewOf(decisionId));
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
    storeFor: documentsOf,
    drafts: (projectId) => draftKeepers.get(projectId)?.store,
    // Editor states live in the view-state registry next to the rest of the tab's view state (F-M4-A-03).
    editorsFor: (projectId) => viewsOf(projectId).editors,
    explorerFolder: (projectId) => session(projectId)?.explorerFolder ?? "",
    gitChanges: (projectId, listener) => session(projectId)?.gitChanges.add(listener) ?? (() => {}),
    trust: projectTrust,
    decisions,
    decisionAnswering,
    jira: {
      // The issue is read and commented on with the Jira site of the document's own project (D-111, S-C3).
      issue: (key, projectId) => ipc.jiraIssue(key, projectId),
      comment: (key, body, projectId) => ipc.jiraComment(key, body, projectId),
      commentPreview: (body) => ipc.jiraCommentPreview(body),
      openUrl: (url) => ipc.openUrl(url),
      ...jiraTransitions,
    },
    github: {
      pr: (projectId, repo, number) => ipc.githubPr(projectId, repo, number),
      // A reply or a resolved thread changes what the widget lists (notifications, review requests).
      reply: (thread, body) => ipc.githubReply(thread, body).finally(() => githubSource.trigger()),
      resolve: (thread, resolved) =>
        ipc.githubResolve(thread, resolved).finally(() => githubSource.trigger()),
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
        trust: projectTrust,
        aiws,
        decisionAuto,
        // The project's file is read again at once (also without a watcher), so the next write has its baseline.
        write: async (id, patch, baseline) => {
          try {
            await ipc.settingsWriteProject(id, patch, baseline);
          } finally {
            await settings.checkProject(id);
          }
        },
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
      },
      claude: { info: () => ipc.claudeInfo(), test: () => ipc.claudeTest() },
      jiraTest: (projectId) => ipc.jiraTest(projectId),
      usage: {
        status: () => ipc.statuslineStatus(),
        install: (version) => ipc.statuslineInstall(version),
        uninstall: (version) => ipc.statuslineUninstall(version),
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
      // The written file's version is the next baseline at once, and the file is read again for the store (also
      // without a watcher, F-M9-R-05).
      write: async (patch, baseline) => {
        try {
          const version = await ipc.settingsWriteGlobal(patch, baseline);
          globalSettings.setState({ version });
        } catch (e) {
          // Refused as changed on disk: the file is read again, so "Save again" has the new baseline (F-M9-Q-05).
          if (toIpcError(e).kind === "Changed") await settings.reloadGlobal();
          throw e;
        }
        await settings.reloadGlobal();
      },
    },
  };

  const explorer: ExplorerServices = {
    ipc,
    changes,
    aiwsChanges: {
      subscribe: (projectId, listener) =>
        session(projectId)?.aiwsFolderChanges.add(listener) ?? (() => {}),
    },
    aiws,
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
      showDocuments(projectId);
      documentsOf(projectId)
        .getState()
        .open(path, {
          ...(options?.preview === undefined ? {} : { preview: options.preview }),
          ...(options?.root === undefined || options.root === "project"
            ? {}
            : { root: options.root }),
        });
    },
    pathMoved: (projectId, from, to, root = "project") => {
      // Reported after an async rename: the project may have closed meanwhile (F-M3-Q-03).
      const s = session(projectId);
      if (!s) return;
      s.docs.getState().pathMoved(from, to, root);
      // Recents follow renames and moves (F-T-M3-12-15); they are the project's files only (D-115).
      if (root === "project") setRecents(s, movePaths(s.recents, from, to));
    },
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
      widgets: [
        // The project's own decisions (T-M7-02, AC-M7-12); a decision opens as a Documents tab (D-160), History as
        // the `decision-history` tab (T-M7-03), "Open Inbox window" the Decision Inbox window on the project (T-M7-06).
        decisionsWidget({
          decisions,
          projectName: (id) =>
            store.getState().projects.find((p) => p.id === id)?.name ?? "this project",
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
          openInbox: (id) => {
            Promise.resolve()
              .then(() => ipc.inboxOpen(id))
              .catch((e: unknown) =>
                notify(`Could not open the Decision Inbox window: ${toIpcError(e).message}`),
              );
          },
          notify,
        }),
        gitWidget(gitSource),
        jiraWidget(jiraSourceOf, jiraTransitions),
        githubWidget(githubSourceOf, {
          openUrl: (url) => ipc.openUrl(url),
          notify,
          projectSettings,
        }),
        activityWidget(activitySource),
        changelogWidget(changelogSource),
        agentsWidget({
          source: agentsSource,
          rootOf: (id) => store.getState().projects.find((p) => p.id === id)?.root ?? null,
          hookStatus: (projectId) => claudeWorklog.hookStatus(projectId),
          settings: globalSettings,
          projectSettings,
        }),
        claudeWidget({
          snapshot: claudeSource,
          send: (projectId, line) => claudeWorklog.send(projectId, line),
          hookStatus: (projectId) => claudeWorklog.hookStatus(projectId),
        }),
      ],
      settings: globalSettings,
      projectSettings,
      decisions,
      openFile: (projectId, path) => explorer.openFile(projectId, path, { preview: true }),
      // A changed file from the Git widget: its diff (F14-12).
      openDiff: (projectId, path) => {
        showDocuments(projectId);
        documentsOf(projectId).getState().open(path, { mode: "diff", preview: true });
      },
      openView: (projectId, view) => {
        showDocuments(projectId);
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
      newDocument: (projectId) => documentsOf(projectId).getState().newUntitled(),
      quickOpen,
      confirmCloseProject,
      gitSource,
      agentsSource,
      usageSource,
      decisions,
      decisionNotices,
      openSettings: (projectId) => {
        showDocuments(projectId);
        documentsOf(projectId).getState().openView("settings");
      },
      openUrl: (url) =>
        ipc.openUrl(url).catch((e) => notify(`Could not open ${url}: ${toIpcError(e).message}`)),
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
