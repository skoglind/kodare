// A pending send is not pushed back by further changes, so a stream of them cannot starve it.
import type { RootKind } from "../ipc/types";
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import { parentOf } from "../state/explorer";
import { PICTURES_DIR } from "../state/paths";
import type { ProjectStoreApi } from "../state/projectStore";
import type { ProjectSession } from "./projectSession";

interface WatchingDeps {
  ipc: Pick<Ipc, "watchSet" | "watchListen">;
  store: ProjectStoreApi;
  session(projectId: string): ProjectSession | undefined;
  sessions(): Iterable<ProjectSession>;
  notify(text: string): void;
  globalSettingsChanged(): void;
  projectSettingsChanged(projectId: string): void;
  windowFiles(projectId: string, root: RootKind): string[];
}

export interface Watching {
  send(projectId: string, delay?: number): void;
  workTreeChanged(projectId: string): void;
  relist(projectId: string): void;
}

/** Matches no set, so the next send goes again against the new root (or clears the old one's). */
export const AIWS_CHANGED = "\u0000changed";

function listedDirs(store: ProjectStoreApi, projectId: string): string[] | null {
  const project = store.getState().projects.find((p) => p.id === projectId);
  return project ? ["", ...project.state.explorer.expanded] : null;
}

const isProjectSettingsPath = (p: string): boolean =>
  p === ".kodare/settings.json" || p === ".kodare/config.json";

const isGitPath = (p: string) => p.startsWith(".git/");

/**
 * Gathered, not debounced: a stream of writes (a build) still refreshes the Git status, about twice
 * a second at most.
 */
const WORK_TREE_DELAY = 500;

const WATCH_RETRY_MS = 1500;

const isWorktreeRecord = (p: string) =>
  p === ".git/worktrees" || /^\.git\/worktrees\/[^/]+$/.test(p);

const openFiles = (
  windowFiles: WatchingDeps["windowFiles"],
  session: ProjectSession,
  root: RootKind = "project",
): string[] => {
  const own = session.docs
    .getState()
    .docs.flatMap((d) => (d.kind === "file" && d.path !== null && d.root === root ? [d.path] : []));
  const theirs = windowFiles(session.id, root).filter((p) => !own.includes(p));
  return theirs.length > 0 ? [...own, ...theirs] : own;
};

function aiwsDirs(store: ProjectStoreApi, session: ProjectSession): string[] {
  const s = session.aiws;
  if (!s || s.insideRoot || (s.state !== "ok" && s.state !== "notWritable")) return [];
  const project = store.getState().projects.find((p) => p.id === session.id);
  return ["", ...(project?.state.explorer.aiwsExpanded ?? [])];
}

/**
 * A failure is not said here: the tabs show their own read errors, and the set is sent again with
 * the next change.
 */
function sendAiws({ ipc, store, windowFiles }: WatchingDeps, session: ProjectSession): void {
  const files = openFiles(windowFiles, session, "aiWorkspace");
  const dirs = aiwsDirs(store, session);
  const key = JSON.stringify([dirs, files]);
  const watch = session.watch;
  if (
    watch.aiwsSent === key ||
    (watch.aiwsSent === null && files.length === 0 && dirs.length === 0)
  )
    return;
  watch.aiwsSent = key;
  ipc.watchSet(session.id, dirs, files, "aiWorkspace").then(
    () => {
      if (session.disposed) return;
      // A file read or a folder listed just before its watch began is checked once more.
      if (files.length > 0) session.aiwsFileChanges.emit(files);
      dirs.forEach((d) => session.aiwsFolderChanges.emit(d));
    },
    () => {
      if (!session.disposed) watch.aiwsSent = null;
    },
  );
}

const REFRESH_HINT = "Press F5 in the Explorer to update.";

export function createWatching(deps: WatchingDeps): Watching {
  const { ipc, store, notify, windowFiles } = deps;
  let limitNoticed = false;
  let unavailableNoticed = false;

  const sameSet = (a: Set<string>, b: string[]) =>
    a.size === new Set(b).size && b.every((x) => a.has(x));

  const send = (projectId: string, delay = 100) => {
    const session = deps.session(projectId);
    if (!session || session.watch.timer !== null) return;
    session.watch.timer = setTimeout(() => {
      const watch = session.watch;
      watch.timer = null;
      const dirs = listedDirs(store, projectId);
      if (session.disposed || !dirs) return;
      sendAiws(deps, session);
      const files = openFiles(windowFiles, session);
      if (watch.synced && sameSet(watch.dirs, dirs) && sameSet(watch.files, files)) return;
      const again = !watch.synced;
      watch.synced = true;
      const before = watch.dirs;
      const filesBefore = watch.files;
      watch.dirs = new Set(dirs);
      watch.files = new Set(files);
      ipc.watchSet(projectId, dirs, files).then(
        (unwatched) => {
          if (session.disposed) return;
          watch.retries = 0;
          // A folder listed just before its watch began may have changed in between.
          dirs.filter((d) => !before.has(d)).forEach((d) => session.folderChanges.emit(d));
          // The backend watches it by itself, once it exists.
          if (again) session.folderChanges.emit(PICTURES_DIR);
          // Likewise a file, e.g. opened by Ctrl+P in a folder that was not watched.
          const addedFiles = files.filter((f) => !filesBefore.has(f));
          if (addedFiles.length > 0) session.fileChanges.emit(addedFiles);
          // Likewise a `git init` in the root: the Git source would keep showing the repository it
          // found first.
          if (dirs.includes("") && !before.has("")) session.gitChanges.emit();
          // Once per session: a system limit leaves some folders unwatched.
          if (unwatched > 0 && !limitNoticed) {
            limitNoticed = true;
            notify(
              `Changes in some folders may not show: the system lets Kodare watch no more folders. ${REFRESH_HINT}`,
            );
          }
        },
        (e: unknown) => {
          // A project closing meanwhile is not a failure.
          if (session.disposed) return;
          watch.synced = false;
          watch.dirs = before;
          watch.files = filesBefore;
          const err = toIpcError(e);
          if (err.kind === "Unavailable") {
            if (!unavailableNoticed) {
              unavailableNoticed = true;
              notify(
                `Changes on disk will not be noticed: ${err.message.replace(/\.$/, "")}. ${REFRESH_HINT}`,
              );
            }
            return;
          }
          watch.retries += 1;
          if (watch.retries <= 1) send(projectId, WATCH_RETRY_MS);
          else if (watch.retries === 2) {
            const name = store.getState().projects.find((p) => p.id === projectId)?.name;
            notify(
              `Changes on disk in ${name ?? "a project"} may not show: ${err.message.replace(/\.$/, "")}. ${REFRESH_HINT}`,
            );
          }
        },
      );
    }, delay);
  };

  const workTreeChanged = (projectId: string) => {
    const session = deps.session(projectId);
    if (!session || session.disposed || session.watch.gitTimer !== null) return;
    session.watch.gitTimer = setTimeout(() => {
      session.watch.gitTimer = null;
      if (session.disposed) return;
      session.sources.git?.trigger();
      session.sources.gitChanges?.trigger();
    }, WORK_TREE_DELAY);
  };

  const relist = (projectId: string) => {
    const session = deps.session(projectId);
    const dirs = listedDirs(store, projectId);
    if (session && dirs) dirs.forEach((d) => session.folderChanges.emit(d));
  };

  store.subscribe((s, before) => {
    if (s.projects === before.projects) return;
    for (const p of s.projects) {
      const old = before.projects.find((q) => q.id === p.id);
      if (
        old?.state.explorer.expanded !== p.state.explorer.expanded ||
        old?.state.explorer.aiwsExpanded !== p.state.explorer.aiwsExpanded
      )
        send(p.id);
    }
  });

  ipc
    .watchListen((batch) => {
      if (batch.globalSettings || batch.rescan) deps.globalSettingsChanged();
      // Events were lost.
      if (batch.rescan) {
        for (const session of deps.sessions()) {
          deps.projectSettingsChanged(session.id);
          relist(session.id);
          session.folderChanges.emit(PICTURES_DIR);
          session.fileChanges.emit(openFiles(windowFiles, session));
          session.aiwsFileChanges.emit(openFiles(windowFiles, session, "aiWorkspace"));
          aiwsDirs(store, session).forEach((d) => session.aiwsFolderChanges.emit(d));
          session.gitChanges.emit();
        }
      }
      for (const { id, root, paths } of batch.projects) {
        const session = deps.session(id);
        if (!session) continue;
        if (root === "aiWorkspace") {
          session.aiwsFileChanges.emit(paths);
          const changed = new Set<string>();
          for (const path of paths) {
            changed.add(parentOf(path));
            changed.add(path);
          }
          changed.forEach((d) => session.aiwsFolderChanges.emit(d));
          continue;
        }
        // An expanded `.git` and an open `.git/config` follow these changes too.
        if (paths.some(isGitPath)) session.gitChanges.emit();
        // The commits did not change: the blame waits for `.git`.
        if (paths.some((p) => p !== ".git" && !isGitPath(p))) workTreeChanged(id);
        // The backend adds or drops its own watches when the set is sent again: a new repository,
        // ref folder, worktree record or pictures folder.
        if (
          paths.includes(".git") ||
          paths.includes(PICTURES_DIR) ||
          paths.some((p) => p.startsWith(".git/refs/") || isWorktreeRecord(p))
        ) {
          if (paths.includes(".git")) session.gitChanges.emit();
          session.watch.synced = false;
          send(id);
        }
        const dirs = new Set<string>();
        for (const path of paths) {
          dirs.add(parentOf(path));
          dirs.add(path); // its contents may have gone with it
        }
        dirs.forEach((d) => session.folderChanges.emit(d));
        session.fileChanges.emit(paths);
        if (paths.some(isProjectSettingsPath)) deps.projectSettingsChanged(id);
      }
    })
    .catch((e) =>
      notify(
        `Changes on disk will not be noticed: ${toIpcError(e).message.replace(/\.$/, "")}. ${REFRESH_HINT}`,
      ),
    );

  return { send, relist, workTreeChanged };
}
