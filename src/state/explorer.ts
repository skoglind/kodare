// Paths are the backend's wire paths ("" = the root): ancestry is a string prefix.
import type { DirEntry, DirListing } from "../ipc/types";
import { displayName, isWithin, movedPath } from "./wirePath";
import { LOADING_TEXT } from "../text/loading";

export type DirState =
  | { status: "loading" }
  | { status: "loaded"; listing: DirListing }
  | { status: "error"; message: string };

type TreeCache = ReadonlyMap<string, DirState>;

export interface Row {
  entry: DirEntry;
  /** 0 for the root's children. */
  depth: number;
  /** A directory (or a link to one) inside the root. */
  expandable: boolean;
  expanded: boolean;
  /** Links pointing outside the root or nowhere are not. */
  usable: boolean;
}

export const isUsable = (e: DirEntry): boolean => !e.outsideRoot && !e.broken;

const isExpandable = (e: DirEntry): boolean => e.kind === "dir" && isUsable(e);

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** Outermost first; not "" and not `path` itself. */
export function ancestorsOf(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

export type Item =
  | { kind: "row"; row: Row; key: string; posinset: number; setsize: number }
  | { kind: "message"; key: string; depth: number; text: string; error: boolean };

/** A directory's LOADING_TEXT or error is right below it, a cut-off notice after its children. */
export function displayItems(cache: TreeCache, expanded: ReadonlySet<string>): Item[] {
  const items: Item[] = [];
  const add = (dir: string, depth: number) => {
    const state = cache.get(dir);
    if (state?.status === "loading" && dir !== "") {
      items.push({
        kind: "message",
        key: `${dir}\0loading`,
        depth,
        text: LOADING_TEXT,
        error: false,
      });
    }
    if (state?.status === "error") {
      items.push({
        kind: "message",
        key: `${dir}\0error`,
        depth,
        text: `Could not list the folder: ${state.message}`,
        error: true,
      });
    }
    if (state?.status !== "loaded") return;
    const entries = state.listing.entries;
    entries.forEach((entry, i) => {
      const expandable = isExpandable(entry);
      const open = expandable && expanded.has(entry.path);
      const row = { entry, depth, expandable, expanded: open, usable: isUsable(entry) };
      items.push({ kind: "row", row, key: entry.path, posinset: i + 1, setsize: entries.length });
      if (open) add(entry.path, depth + 1);
    });
    if (state.listing.limited) {
      items.push({
        kind: "message",
        key: `${dir}\0limited`,
        depth,
        text: "Too many files to show them all. Quick open finds the rest.",
        error: false,
      });
    }
  };
  add("", 0);
  return items;
}

/** A cut-off listing proves nothing. */
export function pruneExpanded(
  expanded: readonly string[],
  dir: string,
  listing: { entries: readonly DirEntry[]; limited: boolean },
): readonly string[] {
  if (listing.limited) return expanded;
  const present = new Set(listing.entries.filter((e) => e.kind === "dir").map((e) => e.path));
  const gone = expanded.filter((p) => p !== dir && parentOf(p) === dir && !present.has(p));
  if (gone.length === 0) return expanded;
  return expanded.filter((p) => !gone.some((g) => isWithin(p, g)));
}

/** Nested expansion is remembered. */
export function toggleExpanded(expanded: readonly string[], path: string): string[] {
  return expanded.includes(path) ? expanded.filter((p) => p !== path) : [...expanded, path];
}

export function reveal(expanded: readonly string[], path: string): string[] {
  const missing = ancestorsOf(path).filter((a) => !expanded.includes(a));
  return missing.length === 0 ? [...expanded] : [...expanded, ...missing];
}

export function movePaths(paths: readonly string[], from: string, to: string): string[] {
  return paths.map((p) => movedPath(p, from, to));
}

/** `[start, end)` in UTF-16 units: the name without its last extension; dotfiles whole. */
export function stemSelection(name: string, isDir: boolean): [number, number] {
  const dot = name.lastIndexOf(".");
  return !isDir && dot > 0 ? [0, dot] : [0, name.length];
}

/** The backend checks again. */
export function nameProblem(name: string): string | null {
  if (name.trim() === "") return "Enter a name.";
  if (name === "." || name === "..") return `"${name}" cannot be used as a name.`;
  if (name.includes("/")) return "A name cannot contain /.";
  if (name.includes("\0")) return "A name cannot contain a NUL character.";
  return null;
}

export { displayName, isWithin };

export function dropListings(cache: TreeCache, path: string): Map<string, DirState> {
  const next = new Map<string, DirState>();
  for (const [dir, state] of cache) if (!isWithin(dir, path)) next.set(dir, state);
  return next;
}
