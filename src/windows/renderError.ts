import { tauriIpc } from "../ipc/commands";

/** A failed write is not another error. */
export const logRenderError = (message: string) =>
  void tauriIpc.diagnosticsLog(message).catch(() => undefined);
