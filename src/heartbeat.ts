// Sent from the main thread, so a page whose script hangs stops sending: the backend forces a held
// close only then. A failed beat only makes it offer that sooner.
import type { Ipc } from "./ipc/commands";

const HEARTBEAT_MS = 1000;

export function startHeartbeat(ipc: Pick<Ipc, "windowHeartbeat">): () => void {
  const beat = () => void ipc.windowHeartbeat().catch(() => undefined);
  beat();
  const timer = setInterval(beat, HEARTBEAT_MS);
  return () => clearInterval(timer);
}
