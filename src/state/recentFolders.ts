// Recent folders for the start screen and the `+` menu (T-INV-57, UX-03): the recently opened roots that are not open
// now, newest first, each with its folder name, its parent folder for display (home as `~`) and whether it still
// exists (as the backend last said; unknown until it has answered).
import { tildePath } from "./homeFolder";

export interface RecentFolder {
  root: string;
  /** The folder's own name (the last part of the root). */
  name: string;
  /** The folder it is in, home as `~` (`~/src`), for telling folders of the same name apart. */
  parent: string;
  /** False: the backend found no folder there; null: not checked yet (shown as there). */
  exists: boolean | null;
}

/** The folder name of `root` (`/a/b/` → `b`; `/` stays `/`). */
export function folderName(root: string): string {
  const parts = root.split("/").filter((p) => p !== "");
  return parts.at(-1) ?? "/";
}

/** The parent of `root` for display, home as `~` (`/home/u/src/app` → `~/src`). */
export function parentDisplay(root: string, homes?: readonly string[]): string {
  const trimmed = root.replace(/\/+$/, "");
  const cut = trimmed.lastIndexOf("/");
  const parent = cut <= 0 ? "/" : trimmed.slice(0, cut);
  return tildePath(parent, homes);
}

/**
 * The recent roots that are not open (`openRoots`), in the order given (newest first), with what the start screen
 * shows of each. `exists` maps a root to the backend's answer.
 */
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
