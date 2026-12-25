// Where the user was in a project: small values kept over a restart in `project.json` (`view`). A
// saved value is untrusted: each reader brings its own check, and one that does not fit is as if it
// was never saved. Never texts of files, search hits or secrets.
import { plausiblePath } from "./paths";

/** Characters of the saved JSON; a larger one is dropped whole. */
const MAX_VIEW = 256 * 1024;
const MAX_KEYS = 200;
const MAX_TEXT = 1000;

export type Check<T> = (saved: unknown) => T | null;

export const isFlag: Check<boolean> = (v) => (typeof v === "boolean" ? v : null);
export const isText: Check<string> = (v) =>
  typeof v === "string" && v.length <= MAX_TEXT ? v : null;
export const isAmount: Check<number> = (v) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e9 ? v : null;
export const isPath: Check<string> = (v) => (typeof v === "string" && plausiblePath(v) ? v : null);
export const oneOf =
  <T extends string>(...values: readonly T[]): Check<T> =>
  (v) =>
    values.find((x) => x === v) ?? null;

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const kept = new Map<string, Map<string, unknown>>();
const listeners = new Set<(projectId: string) => void>();

/** Something a snapshot reads has changed. */
export function touchView(projectId: string): void {
  for (const l of listeners) l(projectId);
}

export function onViewTouched(listener: (projectId: string) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The parts of a saved view that are not `kept` themselves, or null for one that does not fit. */
export function loadView(projectId: string, saved: unknown): Record<string, unknown> | null {
  if (!isRecord(saved) || JSON.stringify(saved).length > MAX_VIEW) return null;
  if (isRecord(saved.kept))
    kept.set(projectId, new Map(Object.entries(saved.kept).slice(0, MAX_KEYS)));
  return saved;
}

export function readKept<T>(projectId: string, key: string, check: Check<T>): T | null {
  return check(kept.get(projectId)?.get(key));
}

/** Null forgets it. */
export function keep(projectId: string, key: string, value: unknown): void {
  const values = kept.get(projectId);
  if ((values?.get(key) ?? null) === value) return;
  if (value === null) values?.delete(key);
  else if (values) values.set(key, value);
  else kept.set(projectId, new Map([[key, value]]));
  touchView(projectId);
}

export const keptValues = (projectId: string): Record<string, unknown> =>
  Object.fromEntries(kept.get(projectId) ?? []);

export const forgetKept = (projectId: string): void => void kept.delete(projectId);

export const resetKept = (): void => kept.clear();
