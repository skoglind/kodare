// The page's heartbeat (T-SAFE-01, J2, AC-M4-25): the backend forces a held close only when these have stopped for
// 10 s, and then only after a native confirmation. Sent from the main thread, so a page whose script hangs stops
// sending. Failures are ignored: a missed beat only makes the backend offer the confirmation sooner.
import type { Ipc } from "./ipc/commands";

/** How often the page tells the backend it is alive. */
export const HEARTBEAT_MS = 1000;

/** Starts the heartbeat (one at once, then every HEARTBEAT_MS); returns its stop. */
export function startHeartbeat(ipc: Pick<Ipc, "windowHeartbeat">): () => void {
  const beat = () => void ipc.windowHeartbeat().catch(() => undefined);
  beat();
  const timer = setInterval(beat, HEARTBEAT_MS);
  return () => clearInterval(timer);
}
