import { ERROR_KINDS, IpcError } from "./types";

/** What the backend's messages say right after a path. */
const PREDICATES = ["does not exist", "is ", "already exists", "has ", "keeps changing", "cannot "];

/**
 * The backend's `message` for a notice that already names `path`: "src/a.rs: Permission denied" becomes
 * "Permission denied", "src/a.rs does not exist" becomes "it does not exist". A message about another path stays
 * as it is.
 */
export function reasonAbout(message: string, path: string): string {
  if (path === "" || !message.startsWith(path)) return message;
  const rest = message.slice(path.length);
  if (rest.startsWith(": ")) return rest.slice(2);
  if (rest.startsWith(" ") && PREDICATES.some((p) => rest.startsWith(p, 1))) return `it${rest}`;
  return message;
}

export function toIpcError(e: unknown): IpcError {
  if (e instanceof IpcError) return e;
  if (typeof e === "object" && e !== null && "message" in e) {
    const { kind, message } = e as { kind?: unknown; message?: unknown };
    const known = ERROR_KINDS.find((k) => k === kind);
    return new IpcError(known ?? "Unknown", String(message));
  }
  return new IpcError("Unknown", String(e));
}

export function errorText(e: unknown): string {
  return toIpcError(e).message;
}
