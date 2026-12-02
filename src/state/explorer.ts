// Explorer tree model (REQ-EXP-01..05, -07; AC-M3-10, -14, -34): pure functions over the loaded directory listings
// and the expanded set. Paths are the backend's wire paths (opaque, `/`-separated, "" = the root; D-026): a child's
// path is its directory's path + "/" + name, so ancestry is a string prefix.
import type { DirEntry, DirListing } from "../ipc/types";
import { displayName, isWithin, movedPath } from "./wirePath";

/** A directory's listing as the tree knows it. */
export type DirState =
  | { status: "loading" }
  | { status: "loaded"; listing: DirListing }
  | { status: "error"; message: string };

/** Loaded directories by path ("" = the root). */
export type TreeCache = ReadonlyMap<string, DirState>;

export interface Row {
  entry: DirEntry;
  /** 0 for the root's children. */
  depth: number;
  /** Can be expanded: a directory (or a link to one) inside the root. */
  expandable: boolean;
  expanded: boolean;
  /** Can be opened or expanded at all: links pointing outside the root or nowhere cannot (REQ-EXP-05). */
  usable: boolean;
}

/** Whether an entry can be opened or expanded. */
export const isUsable = (e: DirEntry): boolean => !e.outsideRoot && !e.broken;

export const isExpandable = (e: DirEntry): boolean => e.kind === "dir" && isUsable(e);

/** The parent directory's path ("" for an entry in the root). */
export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** Every directory above `path`, outermost first (not "" and not `path` itself). */
export function ancestorsOf(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** Whether `path` is `dir` or lies beneath it. */

/** The rows shown: the root's children and, recursively, the children of expanded directories. */
export function visibleRows(cache: TreeCache, expanded: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const add = (dir: string, depth: number) => {
    const state = cache.get(dir);
    if (state?.status !== "loaded") return;
    for (const entry of state.listing.entries) {
      const expandable = isExpandable(entry);
      const open = expandable && expanded.has(entry.path);
      rows.push({ entry, depth, expandable, expanded: open, usable: isUsable(entry) });
      if (open) add(entry.path, depth + 1);
    }
  };
  add("", 0);
  return rows;
}

/** One line of the rendered tree: an entry, or a message under a directory (loading, error, cut-off listing). */
export type Item =
  | { kind: "row"; row: Row; key: string; posinset: number; setsize: number }
  | { kind: "message"; key: string; depth: number; text: string; error: boolean };

/**
 * Everything the tree shows, in order (F-T-M3-05-06/-11): rows as in `visibleRows`, a directory's "Loading…" or error
 * right below it, and a cut-off notice after its children.
 */
export function displayItems(cache: TreeCache, expanded: ReadonlySet<string>): Item[] {
  const items: Item[] = [];
  const add = (dir: string, depth: number) => {
    const state = cache.get(dir);
    if (state?.status === "loading" && dir !== "") {
      items.push({
        kind: "message",
        key: `${dir}\0loading`,
        depth,
        text: "Loading…",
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
        text: "Not all entries are shown.",
        error: false,
      });
    }
  };
  add("", 0);
  return items;
}

/**
 * Expanded paths after `dir` was listed with `entries`: expanded directories directly in `dir` that are no longer
 * there are forgotten, with everything below them (F-T-M3-05-08). A cut-off listing proves nothing.
 */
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

/** Expands a collapsed directory or collapses an expanded one (nested expansion is remembered). */
export function toggleExpanded(expanded: readonly string[], path: string): string[] {
  return expanded.includes(path) ? expanded.filter((p) => p !== path) : [...expanded, path];
}

/** `expanded` plus every directory above `path`, so it becomes visible (REQ-NAV-04, D-038). */
export function reveal(expanded: readonly string[], path: string): string[] {
  const missing = ancestorsOf(path).filter((a) => !expanded.includes(a));
  return missing.length === 0 ? [...expanded] : [...expanded, ...missing];
}

/** After `from` was renamed or moved to `to`: paths at or below `from` follow it. */
export function movePaths(paths: readonly string[], from: string, to: string): string[] {
  return paths.map((p) => movedPath(p, from, to));
}

/** What a key does in the tree (AC-M3-10; PageUp / PageDown move by `page` rows, T-INV-60). */
export type TreeAction =
  | { kind: "select"; path: string }
  | { kind: "expand"; path: string }
  | { kind: "collapse"; path: string }
  | { kind: "open"; path: string };

export function keyAction(
  rows: readonly Row[],
  selected: string | null,
  key: string,
  page = 10,
): TreeAction | null {
  if (rows.length === 0) return null;
  const i = rows.findIndex((r) => r.entry.path === selected);
  const row = i >= 0 ? rows[i] : undefined;
  const select = (r: Row | undefined): TreeAction | null =>
    r ? { kind: "select", path: r.entry.path } : null;
  switch (key) {
    case "ArrowDown":
      return select(row ? rows[i + 1] : rows[0]);
    case "ArrowUp":
      return select(row ? rows[i - 1] : rows[rows.length - 1]);
    case "Home":
      return select(rows[0]);
    case "End":
      return select(rows[rows.length - 1]);
    case "PageDown":
      return select(row ? rows[Math.min(rows.length - 1, i + Math.max(1, page))] : rows[0]);
    case "PageUp":
      return select(row ? rows[Math.max(0, i - Math.max(1, page))] : rows[0]);
    case "ArrowRight":
      if (!row?.expandable) return null;
      if (!row.expanded) return { kind: "expand", path: row.entry.path };
      return rows[i + 1]?.depth === row.depth + 1 ? select(rows[i + 1]) : null;
    case "ArrowLeft": {
      if (!row) return null;
      if (row.expanded) return { kind: "collapse", path: row.entry.path };
      const parent = parentOf(row.entry.path);
      return parent === "" ? null : select(rows.find((r) => r.entry.path === parent));
    }
    case "Enter":
      if (!row || !row.usable) return null;
      if (row.expandable) {
        return { kind: row.expanded ? "collapse" : "expand", path: row.entry.path };
      }
      return row.entry.kind === "file" ? { kind: "open", path: row.entry.path } : null;
    default:
      return null;
  }
}

/**
 * The part of a name selected when renaming starts (AC-M3-34): the name without its last extension; dotfiles and
 * names without an extension are selected whole. `[start, end)` in UTF-16 units.
 */
export function stemSelection(name: string, isDir: boolean): [number, number] {
  const dot = name.lastIndexOf(".");
  return !isDir && dot > 0 ? [0, dot] : [0, name.length];
}

/** Why a typed name cannot be used, or null (the backend checks again; AC-M3-03). */
export function nameProblem(name: string): string | null {
  if (name.trim() === "") return "Enter a name.";
  if (name === "." || name === "..") return `"${name}" cannot be used as a name.`;
  if (name.includes("/")) return "A name cannot contain /.";
  if (name.includes("\0")) return "A name cannot contain a NUL character.";
  return null;
}

export { displayName, isWithin };
