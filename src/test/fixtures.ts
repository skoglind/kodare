// Test helpers shared by state tests.
import { vi } from "vitest";
import type { Ipc } from "../ipc/commands";
import type { OpenResult, ProjectState } from "../ipc/types";
import { DEFAULT_LAYOUT } from "../state/layout";

export function projectState(patch: Partial<ProjectState> = {}): ProjectState {
  return {
    layout: { ...DEFAULT_LAYOUT },
    explorer: { expanded: [], showExcluded: false },
    documents: { tabs: [], active: null },
    terminals: { claude: { cwd: null }, personal: { cwd: null } },
    quickOpen: { recents: [] },
    workspace: { tab: "files", collapsed: [] },
    ...patch,
  };
}

export function opened(id: string, root: string, patch: Partial<OpenResult> = {}): OpenResult {
  return {
    id,
    root,
    name: root.split("/").pop() ?? root,
    projectId: `uuid-${id}`,
    persistent: true,
    alreadyOpen: false,
    state: projectState(),
    notices: [],
    ...patch,
  };
}

/**
 * In-memory stand-in for the backend registry: canonical-root dedupe (`aliases` maps e.g. a symlink path to its
 * canonical root), session ids p1, p2, …, and errors shaped like the backend's `{ kind, message }`.
 */
export class FakeBackend implements Pick<Ipc, "projectOpen" | "projectClose"> {
  open = new Map<string, string>(); // id → canonical root
  calls: string[] = [];
  private seq = 0;
  constructor(
    private aliases: Record<string, string> = {},
    private missing: string[] = [],
  ) {}

  async projectOpen(path: string): Promise<OpenResult> {
    this.calls.push(`open ${path}`);
    const root = this.aliases[path] ?? path;
    if (this.missing.includes(root)) throw { kind: "NotFound", message: `${root} does not exist` };
    for (const [id, r] of this.open) {
      if (r === root) return opened(id, root, { alreadyOpen: true, state: null });
    }
    const id = `p${++this.seq}`;
    this.open.set(id, root);
    return opened(id, root);
  }

  async projectClose(id: string): Promise<void> {
    this.calls.push(`close ${id}`);
    if (!this.open.delete(id)) throw { kind: "UnknownProject", message: "unknown project" };
  }
}

/** A promise with its settle functions exposed, for controlling when an async dependency finishes. */
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** With fake timers: lets queued promise callbacks run (fake timers do not advance microtasks by themselves). */
export const settleFakeTimers = () => vi.advanceTimersByTimeAsync(0);

/** With real timers: waits one macrotask, so every promise callback queued so far has run. */
export const nextMacrotask = () => new Promise<void>((r) => setTimeout(r, 0));
