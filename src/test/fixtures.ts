import { vi } from "vitest";
import type { Ipc } from "../ipc/commands";
import type { ClaudeStatus, OpenResult, ProjectState, SpawnResult } from "../ipc/types";
import { createDocumentsStore } from "../state/documentsStore";
import { DEFAULT_LAYOUT } from "../state/layout";

export function projectState(patch: Partial<ProjectState> = {}): ProjectState {
  return {
    layout: { ...DEFAULT_LAYOUT },
    explorer: { expanded: [] },
    documents: { tabs: [], active: null },
    terminals: { claude: { cwd: null }, personal: { cwd: null } },
    quickOpen: { recents: [] },
    workspace: { tab: "files", collapsed: [] },
    ...patch,
  };
}

/** Without a tab; one that opens a view reads nothing. */
export const noDocuments = () =>
  createDocumentsStore("p1", { fsReadFile: vi.fn(), fsWriteFile: vi.fn() }, vi.fn());

export function opened(id: string, root: string, patch: Partial<OpenResult> = {}): OpenResult {
  return {
    id,
    root,
    name: root.split("/").pop() ?? root,
    projectId: `uuid-${id}`,
    persistent: true,
    state: projectState(),
    notices: [],
    ...patch,
  };
}

/** `aliases` maps a path (e.g. a symlink) to its canonical root. */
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
      if (r === root) return opened(id, root);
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

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Fake timers do not advance microtasks by themselves. */
export const settleFakeTimers = () => vi.advanceTimersByTimeAsync(0);

export const claudeStatus = (patch: Partial<ClaudeStatus> = {}): ClaudeStatus => ({
  state: "idle",
  event: "Stop",
  detail: null,
  sessionId: "s",
  backgroundTasks: null,
  scheduled: false,
  prompts: 0,
  at: 1,
  usage: null,
  unhooked: false,
  startedAt: null,
  ...patch,
});

/** A new shell in `src`, with nothing to tell. */
export const spawnResult = (patch: Partial<SpawnResult> = {}): SpawnResult => ({
  sessionId: "s1",
  agent: "claude",
  cwd: "src",
  notice: null,
  resumeWithheld: null,
  interrupted: null,
  resumed: false,
  outdated: null,
  ...patch,
});
