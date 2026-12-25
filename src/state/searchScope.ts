// Kept with the project. The picker lists only folders the search walks, so every folder
// it offers can have hits.
import { isPath, keep, readKept } from "./keptView";
import { isWithin, movedPath, shownName, shownPath } from "./wirePath";

const KEY = "search.folder";
const listeners = new Set<() => void>();

export function searchScope(projectId: string): string {
  return readKept(projectId, KEY, isPath) ?? "";
}

export function setSearchScope(projectId: string, scope: string): void {
  if (searchScope(projectId) === scope) return;
  keep(projectId, KEY, scope === "" ? null : scope);
  for (const l of listeners) l();
}

export function subscribeSearchScopes(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const scopeAfterMove = (scope: string, from: string, to: string): string =>
  movedPath(scope, from, to);

export const inScope = (path: string, scope: string): boolean => isWithin(path, scope);

export const scopeLabel = (scope: string): string =>
  scope === "" ? "Whole project" : shownPath(scope);

export interface ScopeFolder {
  /** Wire path ("" for the root). */
  path: string;
  /** As shown text ("" for a top-level folder). */
  name: string;
  dir: string;
  /** Lower-case shown path, for filtering. */
  key: string;
}

const byShown = (a: ScopeFolder, b: ScopeFolder) =>
  a.key < b.key ? -1 : a.key > b.key ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

/** Every ancestor included, the root not. */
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

export const MAX_LISTED = 200;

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
