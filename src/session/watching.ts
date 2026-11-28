// Watching (T-M4-03, ADR-0005, D-050): each project's watch set is its expanded folders and its open files, sent
// after 100 ms (a pending send is not pushed back by further changes, F-T-M4-03-04) and only when it changed. The
// backend's change batches reach the Explorer through the session's folder changes and open documents through its
// file changes (T-M4-04); a rescan (events were lost) checks every listed folder, open file and settings file again.
// The AI workspace outside the project forms a second set (`root: "aiWorkspace"`, D-114, T-M5-02): its open files and
// the Explorer node's listed folders (T-M5-07), sent only while there are any (or to clear it) and reported through the
// session's AI-workspace file and folder changes.
import type { RootKind } from "../ipc/types";
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import { parentOf } from "../state/explorer";
import type { ProjectStoreApi } from "../state/projectStore";
import type { ProjectSession } from "./projectSession";

export interface WatchingDeps {
  ipc: Pick<Ipc, "watchSet" | "watchListen">;
  store: ProjectStoreApi;
  session(projectId: string): ProjectSession | undefined;
  sessions(): Iterable<ProjectSession>;
  notify(text: string): void;
  /** Settings changed on disk: the global file (or a rescan), or a project's file. */
  globalSettingsChanged(): void;
  projectSettingsChanged(projectId: string): void;
}

export interface Watching {
  /** Sends project `projectId`'s watch set after `delay` ms (unless a send is already pending). */
  send(projectId: string, delay?: number): void;
  /** Lists every listed folder of the project again (the root and its expanded folders). */
  relist(projectId: string): void;
}

/**
 * Set as `watch.aiwsSent` when the AI workspace changed (T-M5-06): it matches no set, so the next send goes again
 * against the new root (or clears the old one's).
 */
export const AIWS_CHANGED = "\u0000changed";

/** The folders the project lists: the root and its expanded folders. */
function listedDirs(store: ProjectStoreApi, projectId: string): string[] | null {
  const project = store.getState().projects.find((p) => p.id === projectId);
  return project ? ["", ...project.state.explorer.expanded] : null;
}

/** A project's settings files: the local `settings.json` and the shared `config.json` (D-147); a change to either
 * (a `git pull`) reads the project's settings again. */
export const isProjectSettingsPath = (p: string): boolean =>
  p === ".kodare/settings.json" || p === ".kodare/config.json";

/** Entries inside `.git`. */
const isGitPath = (p: string) => p.startsWith(".git/");

/** The paths of the session's open file tabs under `root`. */
const openFiles = (session: ProjectSession, root: RootKind = "project"): string[] =>
  session.docs
    .getState()
    .docs.flatMap((d) => (d.kind === "file" && d.path !== null && d.root === root ? [d.path] : []));

/** The folders the AI workspace node lists (T-M5-07): its root and expanded folders, while the AI workspace outside
 * the project can be listed; none otherwise. */
function aiwsDirs(store: ProjectStoreApi, session: ProjectSession): string[] {
  const s = session.aiws;
  if (!s || s.insideRoot || (s.state !== "ok" && s.state !== "notWritable")) return [];
  const project = store.getState().projects.find((p) => p.id === session.id);
  return ["", ...(project?.state.explorer.aiwsExpanded ?? [])];
}

/** Sends the AI workspace's watch set (the node's listed folders and its open files) when it changed. A failure (an
 * AI workspace that cannot be used now) is not said here: its tabs show their own read errors; the set is sent again
 * with the next change. */
function sendAiws(ipc: WatchingDeps["ipc"], store: ProjectStoreApi, session: ProjectSession): void {
  const files = openFiles(session, "aiWorkspace");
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
      // A file read or a folder listed just before its watch began is checked once more (F-M4-R-02).
      if (files.length > 0) session.aiwsFileChanges.emit(files);
      dirs.forEach((d) => session.aiwsFolderChanges.emit(d));
    },
    () => {
      if (!session.disposed) watch.aiwsSent = null;
    },
  );
}

export function createWatching(deps: WatchingDeps): Watching {
  const { ipc, store, notify } = deps;
  let limitNoticed = false;
  let unavailableNoticed = false;

  const send = (projectId: string, delay = 100) => {
    const session = deps.session(projectId);
    if (!session || session.watch.timer !== null) return;
    session.watch.timer = setTimeout(() => {
      const watch = session.watch;
      watch.timer = null;
      const dirs = listedDirs(store, projectId);
      if (session.disposed || !dirs) return;
      sendAiws(ipc, store, session);
      const files = openFiles(session);
      const key = JSON.stringify([dirs, files]);
      if (watch.sent === key) return;
      watch.sent = key;
      const before = watch.dirs;
      const filesBefore = watch.files;
      watch.dirs = new Set(dirs);
      watch.files = new Set(files);
      ipc.watchSet(projectId, dirs, files).then(
        (unwatched) => {
          if (session.disposed) return;
          watch.retries = 0;
          // A folder listed just before its watch began may have changed in between: list it once more
          // (F-T-M4-03-01).
          dirs.filter((d) => !before.has(d)).forEach((d) => session.folderChanges.emit(d));
          // Likewise a file read just before its watch began, e.g. opened by Ctrl+P in a folder that was not
          // watched: checked once more against the disk (F-M4-R-02).
          const addedFiles = files.filter((f) => !filesBefore.has(f));
          if (addedFiles.length > 0) session.fileChanges.emit(addedFiles);
          // Once per session: a system limit leaves some folders unwatched (F-T-M4-02-07).
          if (unwatched > 0 && !limitNoticed) {
            limitNoticed = true;
            notify(
              "Some folders cannot be watched (the system's inotify limit): changes there may not show until you use Refresh in the Explorer.",
            );
          }
        },
        (e: unknown) => {
          // A project closing meanwhile is not a failure (F-T-M4-03-03).
          if (session.disposed) return;
          watch.sent = null;
          watch.dirs = before;
          watch.files = filesBefore;
          const err = toIpcError(e);
          if (err.kind === "Unavailable") {
            if (!unavailableNoticed) {
              unavailableNoticed = true;
              notify(`Changes on disk will not be noticed: ${err.message}`);
            }
            return;
          }
          // Anything else: try again once.
          watch.retries += 1;
          if (watch.retries <= 1) send(projectId, 1500);
          else if (watch.retries === 2) {
            // Given up: said once per project (T-M4-07).
            const name = store.getState().projects.find((p) => p.id === projectId)?.name;
            notify(
              `Changes on disk in ${name ?? "a project"} may not show: ${err.message.replace(/\.$/, "")}. Use Refresh in the Explorer.`,
            );
          }
        },
      );
    }, delay);
  };

  const relist = (projectId: string) => {
    const session = deps.session(projectId);
    const dirs = listedDirs(store, projectId);
    if (session && dirs) dirs.forEach((d) => session.folderChanges.emit(d));
  };

  // A collapsed or expanded folder changes the watch set.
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
      // Events were lost: every listed folder, open file and settings file is checked again (F-T-M4-02-04,
      // F-T-M4-05-04).
      if (batch.rescan) {
        for (const session of deps.sessions()) {
          deps.projectSettingsChanged(session.id);
          relist(session.id);
          session.fileChanges.emit(openFiles(session));
          session.aiwsFileChanges.emit(openFiles(session, "aiWorkspace"));
          aiwsDirs(store, session).forEach((d) => session.aiwsFolderChanges.emit(d));
          session.gitChanges.emit();
        }
      }
      for (const { id, root, paths } of batch.projects) {
        const session = deps.session(id);
        if (!session) continue;
        // The AI workspace outside the project: its open files (T-M5-02) and the node's listed folders (T-M5-07).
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
        // `.git` entries trigger the Git source (REQ-GIT-04); they reach the Explorer and open tabs as well (an
        // expanded `.git`, an open `.git/config`, F-M9-R-08) — where nothing shows them, nothing happens.
        if (paths.some(isGitPath)) session.gitChanges.emit();
        // A repository created or removed in the root (git init): the backend adds or drops its `.git` watches when
        // the set is sent again.
        // A new ref folder (a branch `feature/x`, a remote) is watched once the set is sent again (T-M9-08).
        if (paths.includes(".git") || paths.some((p) => p.startsWith(".git/refs/"))) {
          if (paths.includes(".git")) session.gitChanges.emit();
          session.watch.sent = null;
          send(id);
        }
        const dirs = new Set<string>();
        for (const path of paths) {
          dirs.add(parentOf(path));
          dirs.add(path); // a listed folder itself (its contents may have gone with it)
        }
        dirs.forEach((d) => session.folderChanges.emit(d));
        session.fileChanges.emit(paths);
        if (paths.some(isProjectSettingsPath)) deps.projectSettingsChanged(id);
      }
    })
    .catch((e) => notify(`Changes on disk will not be noticed: ${toIpcError(e).message}`));

  return { send, relist };
}
