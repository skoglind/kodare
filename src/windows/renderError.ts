import { tauriIpc } from "../ipc/commands";

/** A render exception goes to the local log as well (T-INV-08); a failed write is not another error. */
export const logRenderError = (message: string) =>
  void tauriIpc.diagnosticsLog(message).catch(() => undefined);
