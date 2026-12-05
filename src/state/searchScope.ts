// The search scope (TASK-000102): the folder "Search in files" searches, the project root ("") by default. It is
// kept per project for the session (this window's memory, not saved): chosen in the scope picker or with "Search in
// folder…" on a folder in the Explorer, and reset to the root. The picker lists the folders that hold the project's
// files as the search walks them (fs_list_files: the Explorer filter and Git's ignore rules), so every folder it
// offers can have hits.
import { isWithin, movedPath, shownName, shownPath } from "./wirePath";

const scopes = new Map<string, string>();
const listeners = new Set<() => void>();

/** The folder searched in project `projectId` ("" = the whole project). */
export function searchScope(projectId: string): string {
  return scopes.get(projectId) ?? "";
}

/** Sets the folder searched in project `projectId` ("" = the whole project). */
export function setSearchScope(projectId: string, scope: string): void {
  if (searchScope(projectId) === scope) return;
  if (scope === "") scopes.delete(projectId);
  else scopes.set(projectId, scope);
  for (const l of listeners) l();
}

/** Calls `listener` whenever a project's scope changes; returns the unsubscribe. */
export function subscribeSearchScopes(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Forgets every scope (tests). */
export function resetSearchScopes(): void {
  scopes.clear();
  for (const l of listeners) l();
}

/** The scope after the Explorer renamed or moved `from` to `to`: a scope at or below `from` follows it. */
export const scopeAfterMove = (scope: string, from: string, to: string): string =>
  movedPath(scope, from, to);

/** Whether a hit's file (a wire path) lies in `scope`. */
export const inScope = (path: string, scope: string): boolean => isWithin(path, scope);

/** The scope as shown text: the folder's path, or the whole project for the root. */
export const scopeLabel = (scope: string): string =>
  scope === "" ? "Whole project" : shownPath(scope);

/** A folder the picker offers. */
export interface ScopeFolder {
  /** Wire path ("" for the root). */
  path: string;
  /** Its name and the folder it is in, as shown text ("" for a top-level folder). */
  name: string;
  dir: string;
  /** Lower-case shown path, for filtering. */
  key: string;
}

const byShown = (a: ScopeFolder, b: ScopeFolder) =>
  a.key < b.key ? -1 : a.key > b.key ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

/** The folders holding `files` (wire paths), every ancestor included, in path order (the root not included). */
export function foldersOf(files: readonly string[]): ScopeFolder[] {
  const seen = new Set<string>();
  for (const file of files) {
    let i = file.lastIndexOf("/");
    while (i > 0) {
      const dir = file.slice(0, i);
      if (seen.has(dir)) break;
      seen.add(dir);
      i = dir.lastIndexOf("/");
    }
  }
  return [...seen]
    .map((path) => {
      const slash = path.lastIndexOf("/");
      return {
        path,
        name: shownName(path.slice(slash + 1)),
        dir: slash < 0 ? "" : shownPath(path.slice(0, slash)),
        key: shownPath(path).toLowerCase(),
      };
    })
    .sort(byShown);
}

/** At most this many folders are listed at once; typing narrows the list. */
export const MAX_LISTED = 200;

/**
 * The folders whose shown path contains every space-separated word of `filter` (case-insensitive), at most
 * `limit`, and whether more matched.
 */
export function filterFolders(
  folders: readonly ScopeFolder[],
  filter: string,
  limit = MAX_LISTED,
): { folders: ScopeFolder[]; more: boolean } {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const out: ScopeFolder[] = [];
  for (const f of folders) {
    if (!words.every((w) => f.key.includes(w))) continue;
    if (out.length === limit) return { folders: out, more: true };
    out.push(f);
  }
  return { folders: out, more: false };
}
