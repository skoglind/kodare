// An open request is acted on once per `seq`; a command-line root waits until that project is open
// in the main window.
import type { SideProject } from "../ipc/types";

export interface FollowRequest {
  seq: number;
  projectId: string | null;
  /** A canonical root from the command line. */
  root: string | null;
}

interface FollowMemory {
  seq: number;
  waitingRoot: string | null;
}

export const newFollowMemory = (): FollowMemory => ({ seq: 0, waitingRoot: null });

interface FollowResult {
  active: string | null;
  current: string | null;
  pinned: boolean;
  requested: string | null;
}

export function followProject(
  snapshot: {
    projects: readonly SideProject[];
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
      pinned = match.id !== active;
    }
  }
  if (!open(current) || (!pinned && open(active))) {
    if (!open(current)) pinned = false;
    current = open(active) ? active : (projects[0]?.id ?? null);
  }
  return { active: open(active) ? active : null, current, pinned, requested };
}
