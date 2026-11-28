// `kodare [dir]` (T-M1-08, AC-M1-21/22): directories from the command line — the first start's arguments and those
// handed over by later `kodare` invocations — open as the active project, in addition to the restored ones.
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { Persistence } from "./persistence";
import type { ProjectStoreApi } from "./projectStore";

/**
 * Restores the last session, then starts receiving command-line directories. Listening only after the restore
 * keeps the outcome independent of timing: a directory that was also part of the saved session still ends up
 * active. The backend queues directories that arrive earlier. Opening goes through the store, so an invalid path
 * becomes the usual "Could not open …" notice and an already open one is focused.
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
