// Which project a secondary window shows (T-TASK-g: shared by the Decision Inbox window, T-M7-06, and the Tasks
// window, T-TASK-e). The main window reports its open projects and its active tab through the backend (`inbox_sync`);
// each window applies every snapshot with this one rule:
//
// - **Follow** (the default): the window shows the active project. **Pinned**: it stays on its project.
// - An **open request** is acted on once per `seq`: the project it names is shown, pinned when it is not the active
//   one (asked for by name, it stays even when another tab is active); a command-line root waits until that project
//   is open in the main window (the same command line opens it there).
// - Only open projects: when the shown project closes, the window shows the active one (and follows again), or the
//   first open one, or none.
import type { InboxProject } from "../ipc/types";

/** An open request as both windows' snapshots carry it. */
export interface FollowRequest {
  seq: number;
  projectId: string | null;
  /** A canonical root from the command line; matched once that project is open. */
  root: string | null;
}

/** What a window remembers between snapshots: the last request acted on and a root not open yet. */
export interface FollowMemory {
  seq: number;
  waitingRoot: string | null;
}

export const newFollowMemory = (): FollowMemory => ({ seq: 0, waitingRoot: null });

export interface FollowResult {
  /** The active project, when it is open. */
  active: string | null;
  current: string | null;
  pinned: boolean;
  /** The project a new request named, when it is open (the Inbox selects the request's decision there). */
  requested: string | null;
}

/** Applies a snapshot to the shown project (`current`, `pinned`); updates `memory`. */
export function followProject(
  snapshot: {
    projects: readonly InboxProject[];
    active: string | null;
    request: FollowRequest | null;
  },
  shown: { current: string | null; pinned: boolean },
  memory: FollowMemory,
): FollowResult {
  const { projects, active, request } = snapshot;
  const open = (id: string | null | undefined): id is string =>
    !!id && projects.some((p) => p.id === id);
  let { current, pinned } = shown;
  let requested: string | null = null;
  if (request && request.seq > memory.seq) {
    memory.seq = request.seq;
    memory.waitingRoot = null;
    if (open(request.projectId)) {
      current = requested = request.projectId;
      // Asked for by name: it stays even when another tab is active.
      if (current !== active) pinned = true;
    } else if (request.root !== null) memory.waitingRoot = request.root;
  }
  if (memory.waitingRoot !== null) {
    const match = projects.find((p) => p.root === memory.waitingRoot);
    if (match) {
      current = match.id;
      memory.waitingRoot = null;
      // The command line asked for this one: it stays even when another tab is active.
      pinned = match.id !== active;
    }
  }
  if (!open(current) || (!pinned && open(active))) {
    if (!open(current)) pinned = false;
    current = open(active) ? active : (projects[0]?.id ?? null);
  }
  return { active: open(active) ? active : null, current, pinned, requested };
}
