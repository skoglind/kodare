// Composition root, free of React rendering so it is tested with a fake IPC.
import { agentOf, projectAgents, setAgent, setDeaf } from "./state/agents";
import { setShortcutOverrides } from "./state/shortcuts";
import { announce } from "./ui/announce";
import { openedFrom, showTab } from "./ui/rowFocus";
import { actOnTerminal, focusTerminal, leaveTerminal, showTerminalEnd } from "./ui/focusReturn";
import {
  currentText,
  DECISION_HISTORY_VIEW,
  defaultMode,
  decisionShown,
  decisionViewOf,
  gitHistoryView,
  isDirty,
  isEditableText,
  taskViewOf,
  type ViewId,
} from "./state/documents";
import type { AppServices } from "./App";
import type { Ipc } from "./ipc/commands";
import { toIpcError } from "./ipc/errors";
import { createZoomControl, ZOOM_DEFAULT } from "./ui/appearance";
import { APP_BUILD, buildSummary, fullVersion } from "./appBuild";
import { createCloseFlow, type CloseFlow } from "./state/closeFlow";
import { isManagedFile } from "./ui/integration/agentFiles";
import { giveLine } from "./ui/integration/initDelivery";
import { createIntegration } from "./ui/integration/integrationServices";
import { createActivityStore, linkActivity, type ActivityStoreApi } from "./state/activity";
import { restoreThenListen } from "./state/cli";
import { createPersistentStore, type Persistence } from "./state/persistence";
import type { ProjectStoreApi } from "./state/projectStore";
import { settingsAdvancedOf } from "./state/projects";
import type { DropMessage, FormWindow, StatuslineStatus } from "./ipc/types";
import type { RenderTerminal } from "./terminal/TerminalHost";
import {
  createDocumentsStore,
  targetId,
  type OpenOptions,
  type OpenTarget,
} from "./state/documentsStore";
import { createDocumentsWindowLink } from "./documentsWindow/mainLink";
import { NOTHING_KEPT } from "./state/drafts";
import { createSessionOpener, recentsOf } from "./openSession";
import { createRunNotice } from "./state/runNotice";
import type { Wait } from "./state/waits";
import { createWayBack } from "./state/wayBack";
import { movePaths, parentOf } from "./state/explorer";
import { createNavigation } from "./state/navigation";
import { createDiffComments } from "./state/diffComment";
import type { DocumentsHostValue } from "./ui/documents/DocumentsHost";
import { resetPageRuns, viewsOf } from "./state/viewState";
import { keptValues } from "./state/keptView";
import { savedPlaces } from "./state/tabPlaces";
import { runDocumentCommand } from "./ui/documents/documentCommands";
import { createProjectTrust, isTrusted } from "./state/projectTrust";
import { createTerminalGate } from "./state/terminalGate";
import { createDecisionsStore, summaryOf } from "./state/decisions";
import {
  askQuestion,
  createNextDecision,
  decisionsTab,
  type DecisionsServices,
  createDecisionNotices,
  createDecisionDrafts,
  createAnswerTelling,
  statusText,
  type DecisionAnswering,
} from "./features/decisions";
import { parseView, validTaskId, viewTitleOf } from "./state/viewKinds";
import { shownBaseName } from "./state/wirePath";
import {
  createTasksStore,
  STATUS_LABEL,
  taskEdits,
  tasksSummaryOf,
  tasksTab,
  type TasksServices,
} from "./features/tasks";
import { createAiwsServices } from "./session/aiwsActions";
import { createItemSource } from "./session/itemSource";
import {
  followClaude,
  claudeWidget,
  stoppedText,
  USAGE_HOOK_MOVED,
  usageWidget,
} from "./features/claude";
import type { ExplorerServices, FolderChanges } from "./ui/explorer/ExplorerHost";
import {
  createFontSizeControl,
  createTerminalHost,
  createTerminalSettings,
  type TerminalSettingsStore,
} from "./terminal/liveTerminals";
import type { ProjectSession } from "./session/projectSession";
import { createWatching } from "./session/watching";
import { createGoOn } from "./session/goOn";
import { listenForClose } from "./session/windowClose";
import { createSettingsReload } from "./session/settingsReload";
import {
  createGlobalSettingsStore,
  DEFAULT_WIDGETS,
  type GlobalSettingsStore,
} from "./state/settingsStore";
import { createSettingsWriters } from "./state/settingsWriters";
import {
  chosenAgent,
  createProjectSettingsStore,
  forgetProjectSettings,
  type ProjectSettingsStore,
} from "./state/projectSettingsStore";
import { gitWidget } from "./features/git";
import { jiraWidget, JIRA_SETTINGS, type TransitionServices } from "./features/jira";
import { openSettingsAt } from "./widgets/SettingsButton";
import { githubWidget } from "./features/github";
import { createScreenshots, picturesWidget, createPictureReviews } from "./features/pictures";
import type { ProjectSettingsServices } from "./ui/settings/ProjectSettings";
import { createProjectAutosave } from "./ui/settings/fields";
import { reportProjects } from "./windows/sync";
import { createDataSources } from "./dataSources";
import { createUnsavedWork } from "./unsavedWork";
import { createWindowsLink, takeForms } from "./windows/mainLink";
import { returnFocus } from "./ui/startFocus";
import type { Source } from "./state/sources";
import type { GitStatus } from "./ipc/types";
import type { WorkspaceServices } from "./widgets/WorkspaceHost";
import type { NoticeAction, NoticeLevel } from "./state/notices";
import { notRunning } from "./terminal/claudeInput";
import { memoryKillText } from "./terminal/memoryKill";

interface Booted {
  store: ProjectStoreApi;
  persistence: Persistence;
  activity: ActivityStoreApi;
  terminalSettings: TerminalSettingsStore;
  globalSettings: GlobalSettingsStore;
  projectSettings: ProjectSettingsStore;
  workspace: WorkspaceServices;
  sources: {
    git(projectId: string): Source<GitStatus> | null;
    jiraTransitions: TransitionServices;
  };
  renderTerminal: RenderTerminal;
  explorer: ExplorerServices;
  documents: DocumentsHostValue;
  services: AppServices;
  closeRequested(): Promise<void>;
  closeFlow: CloseFlow;
  ready: Promise<void>;
}

export function bootstrap(
  ipc: Ipc,
  native: Pick<AppServices, "pickDirectory" | "toggleFullscreen">,
): Booted {
  const { store, persistence } = createPersistentStore(ipc, {
    // Before its tabs are back, the saved view is still the true one.
    view: (projectId) => {
      const s = session(projectId);
      if (!s || s.restore !== "no") return undefined;
      return {
        ...s.savedView,
        kept: keptValues(projectId),
        tabs: savedPlaces(projectId, s.docs.getState()),
        window: documentsWindowLink.savedTabs(projectId),
      };
    },
  });
  const notify = (text: string, level?: NoticeLevel, action?: NoticeAction) =>
    store.getState().notify(text, level, undefined, action);
  const copy = (text: string) => ipc.clipboardWrite("clipboard", text);
  /** In the browser. A failure is told here, so no caller can forget it. */
  const openUrl = (url: string) =>
    ipc
      .openUrl(url)
      .catch((e: unknown) => notify(`Could not open ${url}: ${toIpcError(e).message}`, "error"));

  const sessions = new Map<string, ProjectSession>();
  const session = (projectId: string) => sessions.get(projectId);
  /** Each is told of a project that closed. */
  const forgets: ((projectId: string) => void)[] = [];
  /** A store that holds something of each project is made in this. */
  const perProject = <T extends { getState(): { forget(projectId: string): void } }>(
    store: T,
  ): T => {
    forgets.push((projectId) => store.getState().forget(projectId));
    return store;
  };
  const projectOf = (projectId: string) =>
    store.getState().projects.find((p) => p.id === projectId);
  const allSessions = () => sessions.values();
  const documentsWindowLink = createDocumentsWindowLink({
    ipc,
    documents: (projectId) => session(projectId)?.docs,
    drafts: (projectId) => session(projectId)?.draftKeeper ?? undefined,
    showPanel: (projectId) => {
      store.getState().activate(projectId);
      showDocuments(projectId);
    },
    windowFilesChanged: (projectId) => watching.send(projectId),
    commentDiff: (projectId, place) => {
      store.getState().activate(projectId);
      diffComments.getState().ask(projectId, place);
    },
    notify: (text, level) => notify(text, level),
  });
  forgets.push(documentsWindowLink.forget);
  const diffComments = perProject(
    createDiffComments(async (projectId, text, signal) => {
      await claudeInput.sendPrompt(projectId, text, [], signal);
      notify(`Your comment is sent to ${agentOf(projectId).name}`);
    }),
  );
  const showDocumentsFor = (projectId: string, target: OpenTarget) => {
    if (!documentsWindowLink.takes(projectId, target)) showDocuments(projectId);
  };
  /** `focus`: the keyboard moves there; without it a list keeps it, and what opened is told. */
  const shown = (projectId: string, target: OpenTarget, title: string, focus: boolean) => {
    const docs = documentsOf(projectId).getState();
    const here = docs.docs.some((d) => d.id === targetId(target));
    if (!focus) announce(`${title} opened in ${here ? "Documents" : "the Documents window"}`);
    else if (here) {
      leaveTerminal();
      docs.requestFocus(targetId(target));
    }
  };
  const openFile = (projectId: string, path: string, options: OpenOptions, focus = false) => {
    const target: OpenTarget = { kind: "file", path, options };
    showDocumentsFor(projectId, target);
    documentsOf(projectId).getState().open(path, options);
    shown(projectId, target, shownBaseName(path), focus);
  };
  /** A task and a decision always take the focus: they are opened to be worked in. */
  const openView = (projectId: string, view: ViewId, focus = false, preview = false) => {
    const parsed = parseView(view);
    const target: OpenTarget = { kind: "view", view, preview };
    showDocumentsFor(projectId, target);
    documentsOf(projectId).getState().openView(view, false, preview);
    const work = parsed?.kind === "task" || parsed?.kind === "decision";
    if (work) openedFrom(parsed.kind, projectId, parsed.id, null);
    shown(projectId, target, parsed ? viewTitleOf(parsed) : view, focus || work);
  };
  const bringView = (projectId: string, view: ViewId, preview = false) => {
    store.getState().activate(projectId);
    openView(projectId, view, false, preview);
  };

  const terminalSettings = createTerminalSettings();
  const fontSize = createFontSizeControl(terminalSettings, (size) =>
    settingsWriters
      .globalBy(() => ipc.settingsSetFontSize(size))
      .catch((e) => notify(`Could not save the font size: ${toIpcError(e).message}`)),
  );

  ipc
    .terminalMemoryListen((kill) => notify(memoryKillText(kill, projectOf(kill.project)?.name)))
    .catch(() => undefined);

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
  forgets.push((projectId) => forgetProjectSettings(projectSettings, projectId));
  projectSettings.subscribe((now) => {
    const ids = Object.keys(now.byProject).filter((id) => now.byProject[id]?.settings?.terminal);
    projectAgents.setState({
      chosen: Object.fromEntries(ids.map((id) => [id, chosenAgent(now, id)])),
    });
  });
  const keepDrafts = () => globalSettings.getState().settings?.documents?.keepDrafts ?? false;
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
  const settingsWriters = createSettingsWriters({
    ipc,
    globalStore: globalSettings,
    projectStore: projectSettings,
    reloadGlobal: settings.reloadGlobal,
    checkProject: settings.checkProject,
  });

  const activity = createActivityStore();
  linkActivity(activity, store);
  const decisions = perProject(
    createDecisionsStore({
      listen: (onUpdate) => ipc.decisionsListen(onUpdate),
      list: (id, fresh) => ipc.decisionsList(id, fresh),
      show: (id, decisionId) => ipc.decisionShow(id, decisionId),
      archived: (id) => ipc.decisionsArchived(id),
    }),
  );
  const tasks = perProject(
    createTasksStore({
      listen: (onUpdate) => ipc.tasksListen(onUpdate),
      list: (id, fresh) => ipc.tasksList(id, fresh),
      show: (id, taskId) => ipc.taskShow(id, taskId),
      update: (id, taskId, sha, fields) => ipc.taskUpdate(id, taskId, sha, fields),
      setStatus: (id, taskId, status, reason) => ipc.taskSetStatus(id, taskId, status, reason),
      reorder: (id, taskId, position) => ipc.taskReorder(id, taskId, position),
      comment: (id, taskId, text) => ipc.taskComment(id, taskId, text),
      sendBack: (id, taskId, comment) => ipc.taskSendBack(id, taskId, comment),
      create: (id, title) => ipc.taskCreate(id, title),
      archive: (id, taskId, undo) => ipc.taskArchive(id, taskId, undo),
      delete: (id, taskId, sha) => ipc.taskDelete(id, taskId, sha),
      archived: (id) => ipc.tasksArchived(id),
    }),
  );
  const {
    terminalStatus,
    claudeWaiting,
    claudeInput,
    saveBeforeClose,
    of: following,
    untold,
    usageControl,
    idlePause,
    keepGoing,
    subscribe: onClaudeChange,
  } = followClaude({
    ipc,
    store,
    notify,
  });

  const openProjectSettings = (projectId: string, section: string) =>
    openSettingsAt(
      (view) => bringView(projectId, view),
      projectId,
      { tab: "project", section },
      true,
    );
  const { integration, setup, projectOpened, projectTrusted } = createIntegration({
    ipc,
    projectSettings,
    claudeInput,
    refresh: (id) => settings.checkProject(id),
    copy,
    notify: (text, action) => notify(text, "info", action),
    openSettings: openProjectSettings,
  });

  perProject(setup.offers);
  forgets.push((projectId) => {
    setAgent(projectId, null);
    setDeaf(projectId, false);
  });
  perProject(taskEdits);

  void decisions.getState().start();
  void tasks.getState().start();
  const telling = createAnswerTelling({ ...untold, subscribe: onClaudeChange });
  forgets.push(telling.forget);
  const decisionAnswering: DecisionAnswering = {
    telling,
    drafts: perProject(
      createDecisionDrafts({
        answer: (id, decisionId, form, expected) =>
          ipc.decisionAnswer(id, decisionId, form, expected),
      }),
    ),
  };
  const showClaude = (projectId: string) => {
    store.getState().activate(projectId);
    setTimeout(() => {
      focusTerminal(projectId, "claude");
      showTerminalEnd(projectId, "claude");
    }, 0);
  };
  const windowsLink = createWindowsLink({
    listen: (onEvent) => ipc.mainWindowListen(onEvent),
    openFile: (projectId, path, line) => {
      if (!projectOf(projectId)) return;
      store.getState().activate(projectId);
      openFile(projectId, path, line !== null ? { goto: { line } } : { preview: true }, true);
    },
    openDecision: (projectId, decisionId) => openDecisionTab(projectId, decisionId),
    openTask: (projectId, taskId) => openTaskTab(projectId, taskId),
    showProject: (projectId) => {
      if (projectOf(projectId)) showClaude(projectId);
    },
    formsLeft: (window, left, items) => {
      const offer = async (projectId: string, keys: readonly string[]) => {
        // The first offer has read the drafts before: this one must be read after it.
        await session(projectId)?.draftsOffered;
        return session(projectId)?.draftKeeper?.offer(keys);
      };
      void takeForms({ offer, notify }, window, left, items);
    },
  });
  void windowsLink.start();
  const keptInWindows = async (projectId: string): Promise<readonly FormWindow[]> =>
    keepDrafts() ? ipc.sideWindowsKeep(projectId, false).catch(() => []) : [];

  // A revoke forgets every "Run page" click before the views see the new state, so the pages wait
  // behind their gates again at once.
  const projectTrust = perProject(
    createProjectTrust({
      status: (id) => ipc.projectTrustStatus(id),
      set: async (id, trusted) => {
        const after = await ipc.projectTrustSet(id, trusted);
        if (!after.trusted) resetPageRuns(id);
        after.notices.forEach((text) => notify(text));
        sources.refreshJira();
        void settings.checkProject(id);
        return after;
      },
    }),
  );
  const terminalGate = perProject(
    createTerminalGate({
      status: (id) => ipc.terminalGateStatus(id),
      start: (id) => ipc.terminalGateStart(id),
    }),
  );
  projectTrust.subscribe((now, before) => {
    for (const [id, entry] of Object.entries(now.byProject)) {
      const was = isTrusted(before.byProject[id]);
      if (isTrusted(entry) && !was) {
        terminalGate.getState().allow(id);
        projectTrusted(id);
      }
      // A revoke leaves running terminals alone; one that has not started waits again.
      if (!isTrusted(entry) && was) terminalGate.getState().load(id);
    }
  });
  const renderTerminal = createTerminalHost(
    ipc,
    terminalSettings,
    notify,
    {
      gate: terminalGate,
      trust: projectTrust,
      setup: setup.offers,
      aiTools: (id) => ipc.aiToolStatus(id),
      agents: {
        installed: () => ipc.agentsInstalled(),
        // Where the choice that holds was made.
        use: (id, value) => {
          const change = [{ key: "terminal.agent" as const, value }];
          const own = projectSettings.getState().byProject[id]?.shared?.agent != null;
          return own && isTrusted(projectTrust.getState().byProject[id])
            ? settingsWriters.project(id, change)
            : settingsWriters.global(change);
        },
      },
    },
    {
      setCwd: (id, role, cwd) => store.getState().setTerminalCwd(id, role, cwd),
      activity,
      isActive: (id) => store.getState().activeId === id,
      quiet: (id) => following(id)?.pausing ?? false,
      interrupted: (id, on) => claudeWaiting.getState().setInterrupted(id, on),
      links: {
        isFile: (projectId, path) =>
          ipc.fsStat(projectId, path).then(
            (s) => s.kind === "file",
            () => false,
          ),
        open: (projectId, target) => {
          if (target.kind === "url") {
            void openUrl(target.url);
            return;
          }
          if (!projectOf(projectId)) return;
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
    claudeInput,
  );

  const unsavedWork = createUnsavedWork({
    ipc,
    decisions,
    answers: decisionAnswering.drafts,
    tasks,
    windowsLink,
    show: bringView,
    openFile: (projectId, path) => {
      store.getState().activate(projectId);
      openFile(projectId, path, { preview: true }, true);
    },
    showTasks: (projectId) => {
      store.getState().activate(projectId);
      showTab(projectId, "tasks");
    },
    notify,
  });
  const closeFlow = createCloseFlow({
    collect: (ids) => documentsWindowLink.takeBack(ids),
    keep: async (projectId) => {
      const [kept, windows] = await Promise.all([
        session(projectId)?.draftKeeper?.keep(),
        keptInWindows(projectId),
      ]);
      return { ...(kept ?? NOTHING_KEPT), windows };
    },
    projects: () => store.getState().projects,
    documents: (projectId) => session(projectId)?.docs,
    other: unsavedWork.itemsOf,
    show: (projectId, docId) => {
      store.getState().activate(projectId);
      showDocuments(projectId);
      session(projectId)?.docs.getState().activate(docId);
    },
    terminals: (projectIds) => terminalStatus.check(projectIds),
    unsent: (sessionId) => claudeInput.unsent(sessionId),
    goOn: createGoOn({
      ipc,
      global: globalSettings,
      projects: projectSettings,
      save: async (id, choice) => {
        const state = await createProjectAutosave(projectSettingsServices, id)(
          "terminal.onClose",
          choice,
        );
        return state.kind === "failed" ? state.message : null;
      },
      isTrusted: (id) => isTrusted(projectTrust.getState().byProject[id]),
      notify,
    }),
    notify,
    // The poller may be paused while the window is hidden, so what runs in the terminals is asked
    // now.
    claudeSave: async (projectIds) => {
      await terminalStatus.check(projectIds).catch(() => undefined);
      return saveBeforeClose(projectIds);
    },
  });

  const closeRequested = listenForClose({
    ipc,
    store,
    sessions,
    closeFlow,
    persistence,
    flush: [
      () => fontSize.flush(),
      // Read once more: a `cd` in the last 2 s before the close is recorded too, into the state
      // flushed next.
      () => terminalStatus.check(store.getState().projects.map((p) => p.id)),
    ],
    keepDrafts,
    keptInWindows,
    other: unsavedWork.itemsOf,
    notify,
  });

  const restored = restoreThenListen(store, persistence, ipc);
  const takeScreenshot = createScreenshots({
    active: () => store.getState().activeId,
    take: (projectId) => ipc.screenshotTake(projectId),
    refresh: (projectId) => sources.pictures(projectId)?.trigger(),
    open: (projectId, path) => openFile(projectId, path, { preview: true }, true),
    notify,
  });
  void restored
    .then(() => ipc.screenshotListen(() => void takeScreenshot()))
    .catch((e: unknown) => notify(`Screenshots will not work: ${toIpcError(e).message}`, "error"));
  documentsWindowLink
    .start()
    .catch((e: unknown) =>
      notify(`The Documents window will not work: ${toIpcError(e).message}`, "error"),
    );
  // Only once the session's projects are open: never the empty list of a fresh page.
  reportProjects(store, (projects, active) => ipc.projectsSync(projects, active), restored);

  const dropListeners = new Set<(m: DropMessage) => void>();
  ipc
    .dropListen((m) => {
      // No tree takes drops: the token is discarded at once.
      if (dropListeners.size === 0 && typeof m === "object" && "drop" in m) {
        void ipc.dropDiscard(m.drop.token).catch(() => undefined);
        notify("To copy files into the project, drop them onto a folder in the Explorer", "info");
        return;
      }
      dropListeners.forEach((listener) => listener(m));
    })
    .catch((e) => notify(`Dropping files will not work: ${toIpcError(e).message}`));
  const changes: FolderChanges = {
    subscribe: (projectId, listener) =>
      session(projectId)?.folderChanges.add(listener) ?? (() => {}),
  };

  let windowsKeep: boolean | null = null;
  // Turned off, the drafts on disk stay: a settings file broken for a moment can read as off. Only
  // `clearDrafts`, confirmed in Settings, deletes them.
  globalSettings.subscribe((now) => {
    if (!now.settings) return;
    setShortcutOverrides(now.settings.keyboard?.shortcuts ?? {});
    projectAgents.setState({ default: now.settings.terminal?.agent ?? "claude" });
    const keep = now.settings.documents?.keepDrafts ?? false;
    for (const s of sessions.values()) s.draftKeeper?.setEnabled(keep);
    if (keep === windowsKeep) return;
    windowsKeep = keep;
    ipc.sideWindowsKeepDrafts(keep).catch(() => (windowsKeep = null));
  });
  const zoom = createZoomControl({
    current: () => globalSettings.getState().settings?.appearance?.zoom ?? ZOOM_DEFAULT,
    write: (value) => settingsWriters.global([{ key: "appearance.zoom", value }]),
    notify: (text) => notify(text, "error"),
  });
  const runNotice = createRunNotice({
    status: () => ipc.runStatus(),
    draftsOn: keepDrafts,
  });
  void runNotice.start(settings.loaded).catch(() => undefined);
  let usageHookMoved = false;
  const readUsageHook = (s: StatuslineStatus) => {
    usageHookMoved = s.otherPath && !s.installed;
    return s;
  };
  void ipc
    .statuslineStatus()
    .then((s) => {
      readUsageHook(s);
      if (usageHookMoved) notify(USAGE_HOOK_MOVED, "warning");
    })
    .catch(() => undefined);
  const sources = createDataSources({
    ipc,
    store,
    sessions,
    globalSettings,
    projectSettings,
    notify,
  });

  const pictureReviews = createPictureReviews({
    source: sources.pictures,
    trash: (projectId, path) => ipc.fsTrash(projectId, path),
    store: (id, path, savedAt, verdict, comment) =>
      ipc.picturesReview(id, path, savedAt, verdict, comment),
  });
  const openSession = createSessionOpener({
    ipc,
    store,
    sessions,
    sources: sources.ofSession,
    window: documentsWindowLink,
    pictureReviews,
    watching,
    settings,
    projectTrust,
    terminalGate,
    decisions,
    tasks,
    answers: decisionAnswering.drafts,
    saveTaskEdits: unsavedWork.saveTaskEdits,
    decisionSeen: (projectId, seen) => decisionNotices.getState().seen(projectId, seen),
    opened: projectOpened,
    restored,
    keepDrafts,
    forget: (projectId) => forgets.forEach((forget) => forget(projectId)),
    notify,
  });
  const items = createItemSource({
    tasks: (id) => tasksSummaryOf(tasks.getState(), id),
    decisions: (id) => summaryOf(decisions.getState(), id),
    archivedTasks: (id) => ipc.tasksArchived(id),
    archivedDecisions: (id) => ipc.decisionsArchived(id),
    taskState: (e) => STATUS_LABEL[e.status],
    decisionState: (id, e) => statusText(e.status, agentOf(id).name),
  });
  forgets.push(items.forget);
  const syncProjects = (state: ReturnType<typeof store.getState>) => {
    for (const [id, s] of sessions) {
      if (state.projects.some((p) => p.id === id)) continue;
      sessions.delete(id);
      s.dispose();
    }
    for (const p of state.projects) if (!sessions.has(p.id)) openSession(p.id, p.name);
  };
  store.subscribe((state, before) => {
    if (state.projects !== before.projects) syncProjects(state);
  });
  syncProjects(store.getState());
  const documentsOf = (projectId: string) =>
    session(projectId)?.docs ?? createDocumentsStore(projectId, ipc, notify);

  const confirmCloseProject = async (projectId: string): Promise<boolean> => {
    const go = await closeFlow.confirm([projectId], { window: false });
    if (go)
      await Promise.all([
        session(projectId)?.draftKeeper?.discardWritten(),
        ipc.sideWindowsKeep(projectId, true).catch(() => []),
      ]);
    return go;
  };
  const requestReveal = (projectId: string, path: string) => {
    const s = session(projectId);
    if (!s) return;
    store
      .getState()
      .updateLayout(projectId, (l) => (l.explorerVisible ? l : { ...l, explorerVisible: true }));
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
    items,
    last: (projectId: string) => session(projectId)?.fileList ?? null,
    refresh: async (projectId: string) => {
      const s = session(projectId);
      const gen = s ? ++s.refreshes : 0;
      const list = await ipc.fsListFiles(projectId);
      if (s && !s.disposed && s.refreshes === gen) s.fileList = list;
      return list;
    },
    recents: (projectId: string) => recentsOf(store, projectId),
    choose(projectId: string, path: string, line: number | null) {
      void navigation.openAt(projectId, path, {
        goto: line === null ? undefined : { line },
        reveal: true,
        focus: line === null,
        preview: true,
      });
    },
    chooseItem(projectId: string, id: string) {
      if (id.startsWith("TASK-")) return openTaskTab(projectId, id);
      askQuestion(projectId, id);
      openDecisionTab(projectId, id);
    },
  };

  const aiws = createAiwsServices({
    ipc,
    session,
    refresh: (id) => settings.checkProject(id),
    openSettings: (id) => openView(id, "settings"),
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
  const openTaskTab = (projectId: string, taskId: string, options?: { keep?: boolean }) => {
    if (validTaskId(taskId) && projectOf(projectId))
      bringView(projectId, taskViewOf(taskId), options?.keep === false);
  };
  const createFolders = async (id: string) => {
    const status = aiws.current(id);
    if (!status) throw new Error("the AI workspace's status is not known yet");
    await aiws.initialize(id, status.path);
  };
  const tasksServices: TasksServices = {
    tasks,
    documents: documentsOf,
    initialize: createFolders,
    openSettings: (id) => openView(id, "settings"),
    openTask: openTaskTab,
    openWindow: (projectId) => {
      ipc
        .tasksWindowOpen(projectId)
        .catch((e: unknown) => notify(`Could not open the Tasks window: ${toIpcError(e).message}`));
    },
    notify,
    copy,
  };
  const wayBack = createWayBack(store, returnFocus);
  const nextDecision = createNextDecision({
    decisions,
    projects: store,
    wayBack,
    shown: (projectId) => {
      const { docs, activeId } = documentsOf(projectId).getState();
      const active = docs.find((d) => d.id === activeId);
      return active ? decisionShown(active) : null;
    },
    show: (projectId, decisionId) => bringView(projectId, decisionViewOf(decisionId)),
    notify,
  });
  const openDecisionTab = (projectId: string, decisionId: string) => {
    if (projectOf(projectId)) nextDecision.open(projectId, decisionId);
  };
  const goToWait = ({ project, kind, item }: Wait) => {
    if (!projectOf(project.id)) return;
    if (item && kind === "decision") return openDecisionTab(project.id, item.id);
    wayBack.lead(() => {
      if (item) return openTaskTab(project.id, item.id);
      showClaude(project.id);
    });
  };
  const openInboxWindow = (projectId: string, decisionId?: string) => {
    ipc
      .inboxOpen(projectId, decisionId ?? null)
      .catch((e: unknown) =>
        notify(`Could not open the Decision Inbox window: ${toIpcError(e).message}`),
      );
  };
  const decisionsServices: DecisionsServices = {
    decisions,
    documents: documentsOf,
    initialize: createFolders,
    openSettings: (id) => openView(id, "settings"),
    openHistory: (id) => openView(id, DECISION_HISTORY_VIEW),
    openInbox: openInboxWindow,
    copy,
    notify,
  };
  const decisionNotices = createDecisionNotices(decisions, {
    open: openDecisionTab,
    openAll: (projectId) => openInboxWindow(projectId),
    // The backend waits until the user is not at Kodare.
    fresh: (n) => {
      const project =
        n.projectId !== store.getState().activeId ? (projectOf(n.projectId)?.name ?? null) : null;
      ipc
        .decisionDesktopNotify({
          projectId: n.projectId,
          decisionId: n.decisionId,
          title: n.title,
          blocking: n.blocking,
          project,
        })
        .catch(() => undefined);
    },
  });
  // Written or refused, read again at once (also without a watcher).
  const thenChecked = async (id: string, written: Promise<unknown>): Promise<void> => {
    try {
      await written;
    } finally {
      await settings.checkProject(id);
    }
  };
  const projectSettingsServices: ProjectSettingsServices = {
    store: projectSettings,
    name: (id) => projectOf(id)?.name ?? id,
    kodareMd: integration.kodareMd,
    openKodareMd: async (id) => {
      await navigation.openAt(id, (await integration.names(id)).kodareMd, { focus: true });
    },
    agentMd: integration.agentMd,
    managedFilesChanged: (id, listener) =>
      sessions.get(id)?.fileChanges.add((paths) => {
        if (paths.some(isManagedFile)) listener();
      }),
    integration,
    setup,
    trust: projectTrust,
    aiws,
    write: settingsWriters.project,
    gitignoreShare: (id, current) => thenChecked(id, ipc.projectGitignoreShare(id, current)),
    layoutShare: (id, shared, current) =>
      thenChecked(id, ipc.projectLayoutShare(id, shared, current)),
  };
  const documents: DocumentsHostValue = {
    ipc,
    notify,
    editorConfig: (projectId, path, root) => ipc.fsEditorConfig(projectId, path, root),
    storeFor: documentsOf,
    drafts: (projectId) => session(projectId)?.draftKeeper?.store,
    openWindow: () => documentsWindowLink.open(),
    openInTerminal: (projectId, folder) => ipc.terminalCd(projectId, folder),
    copy,
    giveLine: integration.init && giveLine(integration.init),
    commentDiff: (projectId, place) => diffComments.getState().ask(projectId, place),
    pictureReviews,
    otherPlace: {
      label: "Move to window",
      move: (projectId, id) => void documentsWindowLink.moveToWindow(projectId, id),
    },
    editorsFor: (projectId) => viewsOf(projectId).editors,
    explorerFolder: (projectId) => session(projectId)?.explorerFolder ?? "",
    gitChanges: (projectId, listener) =>
      session(projectId)?.gitChangesSeen.add(listener) ?? (() => {}),
    gitChangedFiles: sources.gitChanges,
    trust: projectTrust,
    gate: terminalGate,
    decisions,
    openInbox: openInboxWindow,
    elsewhere: nextDecision.elsewhere,
    decisionAnswering,
    tasks,
    jira: {
      issue: (key, projectId) => ipc.jiraIssue(key, projectId),
      comment: (key, body, projectId) => ipc.jiraComment(key, body, projectId),
      commentPreview: (body) => ipc.jiraCommentPreview(body),
      comments: (key, startAt, projectId) => ipc.jiraComments(key, startAt, projectId),
      copy,
      openUrl,
      openSettings: (projectId, keyboard) =>
        openSettingsAt(
          (view) => documentsOf(projectId).getState().openView(view),
          projectId,
          JIRA_SETTINGS,
          keyboard,
        ),
      ...sources.jiraTransitions,
    },
    github: {
      pr: (projectId, repo, number) => ipc.githubPr(projectId, repo, number),
      reply: (thread, body) => ipc.githubReply(thread, body).finally(sources.refreshGithub),
      resolve: (thread, resolved) =>
        ipc.githubResolve(thread, resolved).finally(sources.refreshGithub),
      comment: (subject, body) => ipc.githubComment(subject, body).finally(sources.refreshGithub),
      openUrl,
      copy,
      notify,
    },
    settingsView: {
      store: globalSettings,
      project: projectSettingsServices,
      advanced: {
        open: (projectId) => {
          const p = projectOf(projectId);
          return p ? settingsAdvancedOf(p.state) : [];
        },
        set: (projectId, tab, open) => store.getState().setSettingsAdvanced(projectId, tab, open),
      },
      jiraTest: (projectId) => ipc.jiraTest(projectId),
      clearDrafts: () =>
        ipc
          .draftsClear()
          .catch((e) => notify(`Could not delete the drafts: ${toIpcError(e).message}`)),
      usageControl: usageControl.store,
      terminalService: () => ipc.terminalServiceRead(),
      endTerminals: (sessions) => ipc.terminalServiceEnd(sessions),
      agents: {
        installed: () => ipc.agentsInstalled(),
        running: (projectId) => projectAgents.getState().byProject[projectId] ?? null,
        restart: (projectId) => actOnTerminal(projectId, "claude", "restart"),
      },
      usage: {
        status: () => ipc.statuslineStatus(),
        install: (version) => ipc.statuslineInstall(version).then(readUsageHook),
        uninstall: (version) => ipc.statuslineUninstall(version).then(readUsageHook),
      },
      jiraToken: {
        status: (projectId) => ipc.jiraTokenStatus(projectId),
        set: (token, host, projectId) =>
          ipc.jiraTokenSet(token, host, projectId).finally(sources.refreshJira),
        remove: (projectId) => ipc.jiraTokenDelete(projectId).finally(sources.refreshJira),
        confirmSite: (host, projectId) =>
          ipc.jiraSiteConfirm(projectId, host).finally(sources.refreshJira),
      },
      openUrl,
      write: settingsWriters.global,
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
    trust: projectTrust,
    worktrees: {
      list: (projectId) => ipc.gitWorktrees(projectId),
      changes: (projectId, listener) =>
        session(projectId)?.gitChangesSeen.add(listener) ?? (() => {}),
      reveal: (projectId, worktree, path) => ipc.gitWorktreeReveal(projectId, worktree, path),
      claude: integration.init,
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
    openFile: (projectId, path, options) =>
      openFile(projectId, path, {
        preview: options?.preview,
        root: options?.root === "project" ? undefined : options?.root,
      }),
    openHistory: (projectId, path) => openView(projectId, gitHistoryView(path)),
    pathMoved: (projectId, from, to, root = "project") => {
      // The project may have closed during the rename.
      const s = session(projectId);
      if (!s) return;
      s.docs.getState().pathMoved(from, to, root);
      documentsWindowLink.pathMoved(projectId, from, to, root);
      if (root === "project")
        store.getState().setRecents(s.id, movePaths(recentsOf(store, s.id), from, to));
    },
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
    recheckDocuments: (projectId) => void session(projectId)?.docs.getState().recheck(),
    openHit: (projectId, hit) =>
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
        gitWidget(sources.git, {
          copy,
          notify,
          openFile: (projectId, path) =>
            openFile(projectId, path, { mode: defaultMode(path), preview: false }),
          reveal: (projectId, path) => requestReveal(projectId, path),
          rootOf: (projectId) => projectOf(projectId)?.root ?? null,
        }),
        jiraWidget(sources.jira, sources.jiraTransitions, {
          copy,
          openUrl,
          notify,
        }),
        githubWidget(sources.github, {
          openUrl,
          notify,
          copy,
          // When the user says so or opens it here, one request each, never sent again.
          markRead: (threads) => ipc.githubMarkRead(threads),
          markAllRead: (id, repos) => ipc.githubMarkAllRead(id, repos),
        }),
        claudeWidget({
          usageOf: sources.usage,
          send: (projectId, line, signal) => claudeInput.send(projectId, line, signal),
          subscribe: onClaudeChange,
          hookStatus: (projectId) => claudeInput.hookStatus(projectId),
          running: (projectId) => claudeInput.claudeRunning(projectId),
          usageHookMoved: () => usageHookMoved,
          idlePause: idlePause.store,
          keepGoing: {
            store: keepGoing.store,
            global: globalSettings,
            project: projectSettingsServices,
          },
          untold: telling,
          stopped: (id) => stoppedText(usageControl.store.getState().byProject[id]),
          claudeVersion: () => ipc.claudeVersion(),
          focusTerminal: (projectId) => void focusTerminal(projectId, "claude"),
          news: {
            source: sources.news,
            global: globalSettings,
            seen: () => ipc.claudeNewsSeen(),
            openUrl: (url) => void openUrl(url),
          },
        }),
        usageWidget({
          usageOf: sources.usage,
          control: usageControl,
          global: globalSettings,
          project: projectSettingsServices,
        }),
        picturesWidget({
          source: sources.pictures,
          read: (projectId, path) => ipc.fsReadImage(projectId, path),
          keep: (projectId, path, on) => ipc.picturesKeep(projectId, path, on),
          paste: (projectId) => ipc.picturesPaste(projectId),
          trash: pictureReviews.trash,
          showInFileManager: (projectId, path) => ipc.revealInFileManager(projectId, path),
          copy,
          notify,
          rootOf: (projectId) => projectOf(projectId)?.root ?? null,
        }),
      ],
      settings: globalSettings,
      projectSettings,
      writeWidgets: (projectId, change) =>
        settingsWriters
          .project(projectId, (now) => [
            { key: "workspace.widgets", value: change(now?.workspace.widgets ?? DEFAULT_WIDGETS) },
          ])
          .catch((e: unknown) =>
            notify(`Could not save the widget choices: ${toIpcError(e).message}`, "error"),
          ),
      decisions,
      decisionsTab: decisionsTab(decisionsServices),
      tasks: { store: tasks, tab: tasksTab(tasksServices) },
      openFile: (projectId, path, options) =>
        openFile(projectId, path, { preview: !options?.keep }),
      openDiff: (projectId, path, options) =>
        openFile(projectId, path, { mode: "diff", preview: !options?.keep }),
      openView: (projectId, view, options) =>
        openView(projectId, view, false, options?.keep === false),
    },
    sources,
    renderTerminal,
    explorer,
    documents,
    services: {
      ...native,
      adjustFontSize: (step) => fontSize.adjust(step),
      adjustZoom: (step) => void zoom.adjust(step),
      newDocument: (projectId) => {
        leaveTerminal();
        documentsOf(projectId).getState().newUntitled();
      },
      documentCommand: (projectId, action) => {
        if (action !== "saveAllDocuments" && action !== "saveDocument") showDocuments(projectId);
        const docs = documentsOf(projectId);
        const switched = runDocumentCommand(docs, action);
        if (switched === null) return;
        leaveTerminal();
        docs.getState().requestFocus(switched);
      },
      quickOpen,
      confirmCloseProject,
      gitSource: sources.git,
      usageOf: sources.usage,
      computerSource: sources.computer,
      decisions,
      decisionNotices,
      runNotice: runNotice.store,
      claudeWaiting,
      waits: { go: goToWait, back: wayBack },
      idlePause: idlePause.store,
      usageControl,
      openSettings: (projectId, focus) => openView(projectId, "settings", focus),
      openSetUp: (projectId) => openProjectSettings(projectId, "settings-project-integration"),
      globalSettings: documents.settingsView && { ...documents.settingsView, project: undefined },
      guide: documents.settingsView && {
        settings: { ...documents.settingsView, project: undefined },
        done: () => ipc.guideDone(),
        offered: () => ipc.guideStatus(),
      },
      openUsageRules: (projectId, focus = true) => openView(projectId, "usage-rules", focus),
      openNextDecision: nextDecision.next,
      openDecisionInbox: (projectId) => openInboxWindow(projectId),
      openDocumentsWindow: () => documentsWindowLink.open(),
      openUrl,
      recentProjects: () => ipc.recentProjects(),
      copyText: copy,
      diffComments: {
        store: diffComments,
        hindrance: (id) => (claudeInput.claudeRunning(id) ? null : notRunning(id)),
      },
      diagnostics: {
        report: () =>
          ipc.diagnosticsReport(`${fullVersion(APP_BUILD)} (${buildSummary(APP_BUILD)})`),
        copy,
      },
    },
    closeRequested,
    closeFlow,
    ready: Promise.all([settings.loaded, restored]).then(() => undefined),
  };
}
