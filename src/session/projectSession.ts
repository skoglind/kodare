// Late replies (a settings read, a watch set, a file list) must check `disposed` and do nothing.
import type { FileList } from "../ipc/types";
import type { DocumentsStoreApi } from "../state/documentsStore";
import { forgetViews } from "../state/viewState";
import { createListeners, type Listeners } from "../state/listeners";
import type {
  AiwsStatus,
  GitChanges,
  GithubInbox,
  GitStatus,
  JiraList,
  PictureList,
  WorklogInfo,
} from "../ipc/types";
import type { DraftKeeper } from "../state/drafts";
import type { Source } from "../state/sources";

export interface WatchState {
  timer: ReturnType<typeof setTimeout> | null;
  dirs: Set<string>;
  files: Set<string>;
  /** False: send again even if the set is the same. */
  synced: boolean;
  retries: number;
  /** As JSON. */
  aiwsSent: string | null;
  gitTimer: ReturnType<typeof setTimeout> | null;
}

export interface SettingsState {
  /** As JSON, or the failure: each is said once. */
  notices: string | null;
  /** As JSON; undefined before the first read. */
  exclude: string | undefined;
  /** An older reply is ignored. */
  reads: number;
}

/**
 * Window focus and `dispose()` reach every source here: a new kind is added here and in the
 * composition root's factory.
 */
export interface ProjectSources {
  git: Source<GitStatus>;
  gitChanges: Source<GitChanges>;
  jira: Source<JiraList>;
  github: Source<GithubInbox>;
  pictures: Source<PictureList>;
}

type AnySource = ProjectSources[keyof ProjectSources];

export const sourcesOf = (sources: Partial<ProjectSources>): AnySource[] =>
  Object.values(sources).filter((s): s is AnySource => s !== undefined);

export interface ProjectSession {
  readonly id: string;
  readonly docs: DocumentsStoreApi;
  readonly folderChanges: Listeners<string>;
  readonly fileChanges: Listeners<readonly string[]>;
  readonly aiwsFileChanges: Listeners<readonly string[]>;
  readonly aiwsFolderChanges: Listeners<string>;
  /** One is kept while no Explorer listens. */
  readonly reveals: Listeners<string>;
  pendingReveal: string | null;
  readonly gitChanges: Listeners<void>;
  /** `gitChanges` for what the user looks at: of a hidden project once, when it is shown. */
  readonly gitChangesSeen: Listeners<void>;
  readonly sources: Partial<ProjectSources>;
  readonly activeFiles: Listeners<string | null>;
  aiws: AiwsStatus | null;
  readonly aiwsStatus: Listeners<AiwsStatus>;
  explorerFolder: string | null;
  fileList: FileList | null;
  refreshes: number;
  draftKeeper: DraftKeeper | null;
  /** The drafts of earlier sessions have been offered. */
  draftsOffered: Promise<unknown>;
  /**
   * "running": nothing is saved meanwhile. "opening": the restore itself opens and activates tabs,
   * which are not "recently opened".
   */
  restore: "no" | "running" | "opening";
  /** The rest of the saved view (state/keptView.ts), by its parts. */
  savedView: Record<string, unknown>;
  /** Null while it is created; undefined when there is none (failed, no AI workspace, refused). */
  worklog: WorklogInfo | null | undefined;
  readonly watch: WatchState;
  readonly settings: SettingsState;
  readonly disposed: boolean;
  onDispose(cleanup: () => void): void;
  dispose(): void;
}

/** `sources` is a factory: the sources may listen to the session's channels. */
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
    gitChangesSeen: createListeners(),
    sources: {},
    explorerFolder: null,
    fileList: null,
    refreshes: 0,
    draftKeeper: null,
    draftsOffered: Promise.resolve(),
    restore: "no",
    savedView: {},
    worklog: null,
    watch: {
      timer: null,
      dirs: new Set(),
      files: new Set(),
      synced: false,
      retries: 0,
      aiwsSent: null,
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
      session.gitChangesSeen.clear();
      for (const source of sourcesOf(session.sources)) source.dispose();
      forgetViews(id);
    },
  };
  if (sources) Object.assign(session.sources, sources(session));
  return session;
}
