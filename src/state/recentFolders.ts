import { tildePath } from "./homeFolder";
import { folderName } from "./paths";

export interface RecentFolder {
  root: string;
  name: string;
  /** Home as `~`. */
  parent: string;
  /** False: the backend found no folder there; null: not checked yet. */
  exists: boolean | null;
}

function parentDisplay(root: string, homes?: readonly string[]): string {
  const trimmed = root.replace(/\/+$/, "");
  const cut = trimmed.lastIndexOf("/");
  const parent = cut <= 0 ? "/" : trimmed.slice(0, cut);
  return tildePath(parent, homes);
}

export function recentFolders(
  recent: readonly string[],
  openRoots: readonly string[],
  exists: ReadonlyMap<string, boolean>,
  homes?: readonly string[],
): RecentFolder[] {
  const open = new Set(openRoots);
  return recent
    .filter((root) => !open.has(root))
    .map((root) => ({
      root,
      name: folderName(root),
      parent: parentDisplay(root, homes),
      exists: exists.get(root) ?? null,
    }));
}
