// Every save of a settings file. One at a time for each file, against the file as last read, so that two at once are both
// kept and a file somebody else has changed since is refused.
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { EffectiveSettings, ProjectSettingPatch, SettingPatch } from "../ipc/types";
import type { ProjectSettingsStore } from "./projectSettingsStore";
import type { GlobalSettingsStore } from "./settingsStore";

/** A function is asked when its turn comes: for a value made from the one before it, as a list is. */
export type Change<P> = P[] | ((now: EffectiveSettings | null) => P[]);

export interface SettingsWriters {
  /** Resolves when the store shows the written file. */
  global(change: Change<SettingPatch>): Promise<void>;
  /** By a command of its own, which gives the file's new version. */
  globalBy(write: () => Promise<string>): Promise<void>;
  /** Resolves when the store shows the written file. */
  project(projectId: string, change: Change<ProjectSettingPatch>): Promise<void>;
}

const made = <P>(change: Change<P>, now: EffectiveSettings | null): P[] =>
  typeof change === "function" ? change(now) : change;

export function createSettingsWriters(deps: {
  ipc: Pick<Ipc, "settingsWriteGlobal" | "settingsWriteProject">;
  globalStore: GlobalSettingsStore;
  projectStore: ProjectSettingsStore;
  /** The files are read again also where no watcher reports them. */
  reloadGlobal(): Promise<void>;
  checkProject(projectId: string): Promise<void>;
}): SettingsWriters {
  const { ipc, globalStore, projectStore } = deps;
  let globalQueue: Promise<unknown> = Promise.resolve();
  const projectQueues = new Map<string, Promise<unknown>>();

  const inGlobal = (write: () => Promise<void>): Promise<void> => {
    const run = globalQueue.then(write);
    globalQueue = run.catch(() => undefined);
    return run;
  };
  const inProject = (id: string, write: () => Promise<void>): Promise<void> => {
    const run = (projectQueues.get(id) ?? Promise.resolve()).then(write);
    const settled = run
      .catch(() => undefined)
      .then(() => {
        if (projectQueues.get(id) === settled) projectQueues.delete(id);
      });
    projectQueues.set(id, settled);
    return run;
  };

  return {
    global: (change) =>
      inGlobal(async () => {
        const { settings, version } = globalStore.getState();
        try {
          globalStore.setState({
            version: await ipc.settingsWriteGlobal(made(change, settings), version),
          });
        } catch (e) {
          // Read again, so that the user's next try is against the file as it is now.
          if (toIpcError(e).kind === "Changed") await deps.reloadGlobal();
          throw e;
        }
        await deps.reloadGlobal();
      }),
    globalBy: (write) =>
      inGlobal(async () => {
        globalStore.setState({ version: await write() });
      }),
    project: (id, change) =>
      inProject(id, async () => {
        const now = projectStore.getState().byProject[id];
        try {
          await ipc.settingsWriteProject(
            id,
            made(change, now?.settings ?? null),
            now?.version ?? null,
          );
        } finally {
          await deps.checkProject(id);
        }
      }),
  };
}
