import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { Persistence } from "./persistence";
import type { ProjectStoreApi } from "./projectStore";

/**
 * Listening only after the restore: a directory that was also part of the saved session still ends
 * up active. The backend queues what arrives earlier.
 */
export async function restoreThenListen(
  store: ProjectStoreApi,
  persistence: Pick<Persistence, "restore">,
  ipc: Pick<Ipc, "cliListen">,
): Promise<void> {
  await persistence.restore();
  try {
    await ipc.cliListen((dir) => void store.getState().open(dir));
  } catch (e) {
    store
      .getState()
      .notify(`Could not open folders from the command line: ${toIpcError(e).message}`);
  }
}
