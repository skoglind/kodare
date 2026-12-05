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
  "Gated",
];

/** What the backend's messages say right after a path ("src/a.rs does not exist", "a.txt is not a folder"). */
const PREDICATES = ["does not exist", "is ", "already exists", "has ", "keeps changing", "cannot "];

/**
 * The backend's `message` as the reason of a notice that already names the file at `path` (exact text, as the
 * backend shows it: `exactPath` of a wire path, or a project's folder): the backend names its path first, so that
 * leading path is dropped and the file is named once (F-T-M4-07-02) — "src/a.rs: Permission denied (os error 13)" →
 * "Permission denied (os error 13)", "src/a.rs does not exist" → "it does not exist". A message about another path
 * ("b.txt already exists", "a.txt or docs does not exist") is returned as it is.
 */
export function reasonAbout(message: string, path: string): string {
  if (path === "" || !message.startsWith(path)) return message;
  const rest = message.slice(path.length);
  if (rest.startsWith(": ")) return rest.slice(2);
  if (rest.startsWith(" ") && PREDICATES.some((p) => rest.startsWith(p, 1))) return `it${rest}`;
  return message;
}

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
