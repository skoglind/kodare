import type { Ipc } from "../ipc/commands";
import type { OnClose } from "../ipc/types";
import type { GoOn } from "../state/closeFlow";
import type { ProjectSettingsStore } from "../state/projectSettingsStore";
import type { GlobalSettingsStore } from "../state/settingsStore";

/** The terminals that can go on in the service when the window closes, and the user's choices about them. */
export function createGoOn({
  ipc,
  global,
  projects,
  save,
  isTrusted,
  notify,
}: {
  ipc: Pick<Ipc, "terminalServiceRead" | "terminalServiceKeep">;
  global: GlobalSettingsStore;
  projects: ProjectSettingsStore;
  /** In the project's own file; resolves to why it was not, or null. */
  save(projectId: string, choice: OnClose): Promise<string | null>;
  /** Only then may a project's own file keep its terminals. */
  isTrusted(projectId: string): boolean;
  notify(text: string): void;
}): GoOn {
  const choice = (id: string) =>
    (projects.getState().byProject[id]?.settings ?? global.getState().settings)?.terminal.onClose ??
    "ask";
  return {
    choices: async (ids) =>
      (await ipc.terminalServiceRead()).place.state === "service"
        ? new Map(ids.map((id) => [id, choice(id)]))
        : null,
    canRemember: isTrusted,
    remember: (ids, value) =>
      Promise.all(
        ids.map(async (id) => {
          const failed = await save(id, value);
          if (failed !== null) notify(`The choice is not remembered. ${failed}`);
        }),
      ),
    tell: (ids) => ipc.terminalServiceKeep([...ids]),
  };
}
