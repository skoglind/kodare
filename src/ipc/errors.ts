// Backend error handling, free of Tauri imports so state modules and their tests can use it.
import { IpcError, type AppErrorKind } from "./types";

/** Every backend error kind; the IPC contract test compares it with the Rust list (F-M2-A-07). */
export const KINDS: readonly AppErrorKind[] = [
  "NotFound",
  "NotADirectory",
  "UnknownProject",
  "UnknownSession",
  "NotWritable",
  "Invalid",
  "Io",
  "Unavailable",
  "OutsideRoot",
  "InvalidName",
  "AlreadyExists",
  "TooLarge",
  "Binary",
  "Changed",
  "BackupFailed",
];

/** Converts whatever a failed `invoke` rejects with into an IpcError (backend errors are `{ kind, message }`). */
export function toIpcError(e: unknown): IpcError {
  if (e instanceof IpcError) return e;
  if (typeof e === "object" && e !== null && "message" in e) {
    const { kind, message } = e as { kind?: unknown; message?: unknown };
    const known = KINDS.find((k) => k === kind);
    return new IpcError(known ?? "Unknown", String(message));
  }
  return new IpcError("Unknown", String(e));
}
