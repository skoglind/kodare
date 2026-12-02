// One open project's frontend state outside the project store (F-M4-A-02, F-M3-A-02/-03, T-M9-00): its documents
// store, the per-project channels (file events, reveals, the active file), the Ctrl+P list and recents, the watch
// and settings bookkeeping, and its worklog folder. Created when the project opens and disposed once when it closes:
// `dispose()` ends timers, drops listeners, forgets the per-tab view state, and marks the session so that late
// replies (a settings read, a watch set, a file list) find it disposed and do nothing.
import type { FileList } from "../ipc/types";
import type { DocumentsStoreApi } from "../state/documentsStore";
import { forgetViews } from "../ui/documents/viewState";
import { createListeners, type Listeners } from "./listeners";
import type {
  ActivityView,
  AiwsStatus,
  ChangelogView,
  GithubInbox,
  GitStatus,
  JiraSearch,
  WorklogInfo,
} from "../ipc/types";
import type { Source } from "../state/sources";

/** The watch set last sent and the one being sent (watching.ts). */
export interface WatchState {
  timer: ReturnType<typeof setTimeout> | null;
  /** The set last sent (its JSON), to skip sending the same again. */
  sent: string | null;
  dirs: Set<string>;
  files: Set<string>;
  retries: number;
  /** The AI workspace's set last sent (its JSON; T-M5-02): the open files of the AI workspace outside the project. */
  aiwsSent: string | null;
  /** The prompts root's set last sent (its open files, TASK-000076). */
  promptsSent: string | null;
  /** A Git status refresh pending after work-tree changes (T-INV-33, WA-02). */
  gitTimer: ReturnType<typeof setTimeout> | null;
}

/** The project settings checks (settingsReload.ts). */
export interface SettingsState {
  /** The notices last shown (their JSON, or the failure), so each is said once. */
  notices: string | null;
  /** The exclude patterns last read (their JSON); undefined before the first read. */
  exclude: string | undefined;
  /** The newest read: an older reply is ignored. */
  reads: number;
}

/** A project's own data sources (F-M9-A-03): one per kind, shared by its widgets and the statusbar. The window's focus
 * reaches each of them and `dispose()` ends each: a new kind is added here and in the composition root's factory. */
export interface ProjectSources {
  /** Git (T-M9-03). */
  git: Source<GitStatus>;
  /** Activity (T-M12-02). */
  activity: Source<ActivityView>;
  /** Changelog (T-M12-03). */
  changelog: Source<ChangelogView>;
  /** Jira, with the project's filters (D-109). */
  jira: Source<JiraSearch>;
  /** GitHub, the project's own repositories only (H9, D-145). */
  github: Source<GithubInbox>;
}

type AnySource = ProjectSources[keyof ProjectSources];

/** Every source of `sources` (for the focus fan-out and dispose). */
export const sourcesOf = (sources: Partial<ProjectSources>): AnySource[] =>
  Object.values(sources).filter((s): s is AnySource => s !== undefined);

export interface ProjectSession {
  readonly id: string;
  readonly docs: DocumentsStoreApi;
  /** Folders to list again (changed on disk or by a save as a new file). */
  readonly folderChanges: Listeners<string>;
  /** Files changed on disk (or to check again): open tabs compare them. */
  readonly fileChanges: Listeners<readonly string[]>;
  /** The same for files of the AI workspace outside the project (paths relative to it, T-M5-02). */
  readonly aiwsFileChanges: Listeners<readonly string[]>;
  /** Folders of the AI workspace outside the project to list again (its Explorer node, T-M5-07). */
  readonly aiwsFolderChanges: Listeners<string>;
  /** Reveal requests for the Explorer; one is kept while no Explorer listens. */
  readonly reveals: Listeners<string>;
  pendingReveal: string | null;
  /** The repository's state files changed (`.git`: HEAD, index, refs, operation markers; REQ-GIT-04). */
  readonly gitChanges: Listeners<void>;
  /** The project's data sources, created with the session (a source does nothing until shown) and disposed with it
   * (F-M9-A-03); empty in a session made without them (tests). */
  readonly sources: Partial<ProjectSources>;
  /** The active file tab's path, for the Explorer's selected row. */
  readonly activeFiles: Listeners<string | null>;
  /**
   * The project's AI workspace as last resolved (T-M5-04): asked for when the project opens and again on every
   * settings reload (a hand edit of either file counts as a change); null until the first answer.
   */
  aiws: AiwsStatus | null;
  /** Each new answer for `aiws`. */
  readonly aiwsStatus: Listeners<AiwsStatus>;
  /** The Explorer's selected folder (or a selected file's folder), where the save dialog starts. */
  explorerFolder: string | null;
  /** Ctrl+P: the last file list, the newest refresh and the recently opened files. */
  fileList: FileList | null;
  refreshes: number;
  recents: string[];
  /** The saved tabs are being restored: nothing is saved meanwhile. */
  restoring: boolean;
  /** Set only while the restore itself opens and activates tabs: those are not "recently opened". */
  restoreOpening: boolean;
  /**
   * The worklog folder with its root (T-M5-06): null while it is created, undefined when that failed, the AI
   * workspace does not exist (REQ-WLOG-02, D-118) or the write gate refused it (H9).
   */
  worklog: WorklogInfo | null | undefined;
  readonly watch: WatchState;
  readonly settings: SettingsState;
  readonly disposed: boolean;
  /** Runs `cleanup` on dispose (e.g. a store subscription's unsubscribe). */
  onDispose(cleanup: () => void): void;
  dispose(): void;
}

/** `sources` makes the project's sources once the session exists (they may listen to its channels). */
export function createProjectSession(
  id: string,
  docs: DocumentsStoreApi,
  sources?: (session: ProjectSession) => ProjectSources,
): ProjectSession {
  const cleanups: (() => void)[] = [];
  let disposed = false;
  const session: ProjectSession = {
    id,
    docs,
    folderChanges: createListeners(),
    fileChanges: createListeners(),
    aiwsFileChanges: createListeners(),
    aiwsFolderChanges: createListeners(),
    reveals: createListeners(),
    pendingReveal: null,
    activeFiles: createListeners(),
    aiws: null,
    aiwsStatus: createListeners(),
    gitChanges: createListeners(),
    sources: {},
    explorerFolder: null,
    fileList: null,
    refreshes: 0,
    recents: [],
    restoring: false,
    restoreOpening: false,
    worklog: null,
    watch: {
      timer: null,
      sent: null,
      dirs: new Set(),
      files: new Set(),
      retries: 0,
      aiwsSent: null,
      promptsSent: null,
      gitTimer: null,
    },
    settings: { notices: null, exclude: undefined, reads: 0 },
    get disposed() {
      return disposed;
    },
    onDispose(cleanup) {
      if (disposed) cleanup();
      else cleanups.push(cleanup);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (session.watch.timer !== null) clearTimeout(session.watch.timer);
      session.watch.timer = null;
      if (session.watch.gitTimer !== null) clearTimeout(session.watch.gitTimer);
      session.watch.gitTimer = null;
      for (const cleanup of cleanups.splice(0)) cleanup();
      session.folderChanges.clear();
      session.fileChanges.clear();
      session.aiwsFileChanges.clear();
      session.aiwsFolderChanges.clear();
      session.reveals.clear();
      session.activeFiles.clear();
      session.aiwsStatus.clear();
      session.gitChanges.clear();
      for (const source of sourcesOf(session.sources)) source.dispose();
      // Per-tab view state kept outside the documents store (F-M4-A-03).
      forgetViews(id);
    },
  };
  if (sources) Object.assign(session.sources, sources(session));
  return session;
}
