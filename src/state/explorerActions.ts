// Explorer operations as pure rules (REQ-EXP-06..08, -11, -13..18; AC-M3-15, -35..-37): which context-menu entries
// apply, where New / Paste go, whether a move is allowed, and the in-app cut / copy clipboard (D-034). Several selected
// entries (T-INV-60) share the menu entries that make sense for many: trash, cut, copy and the paths.
import type { DirEntry } from "../ipc/types";
import { isUsable, isWithin, parentOf } from "./explorer";

export type MenuAction =
  | "newFile"
  | "newFolder"
  | "rename"
  | "duplicate"
  | "trash"
  | "cut"
  | "copy"
  | "paste"
  | "copyPath"
  | "copyRelativePath"
  | "reveal"
  | "openInTerminal"
  /** The Git history of the entry, or of the project folder (T-INV-36). */
  | "showHistory"
  /** "Search in files" limited to this folder (TASK-000102). */
  | "searchInFolder";

/** An entry the clipboard or a move carries. */
export interface FileItem {
  path: string;
  isDir: boolean;
}

/** The in-app clipboard of one project: relative paths only, never the system clipboard (D-034); one entry or the
 * top-level entries of a multi-selection (T-INV-60). */
export interface FileClipboard {
  mode: "cut" | "copy";
  items: readonly FileItem[];
}

/** What the menu was opened on: an entry, several selected entries (T-INV-60), or the root / empty space. */
export type MenuTarget =
  | { kind: "entry"; entry: DirEntry }
  | { kind: "entries"; entries: readonly DirEntry[] }
  | { kind: "root" };

/** The folder that New and Paste use: a directory itself, a file's folder, the root for empty space. */
export function folderOf(target: MenuTarget): string {
  if (target.kind === "root") return "";
  if (target.kind === "entries") return "";
  const e = target.entry;
  return e.kind === "dir" && isUsable(e) ? e.path : parentOf(e.path);
}

/** The menu entries for `target`, in menu order (AC-M3-15). Paste is always listed; the caller disables it when there
 * is nothing (usable) to paste (AC-M3-36). */
export function menuActions(target: MenuTarget): MenuAction[] {
  if (target.kind === "entries") return ["trash", "cut", "copy", "copyPath", "copyRelativePath"];
  const common: MenuAction[] = ["newFile", "newFolder"];
  const tail: MenuAction[] = [
    "paste",
    "copyPath",
    "copyRelativePath",
    "reveal",
    "openInTerminal",
    "showHistory",
  ];
  if (target.kind === "root") return [...common, ...tail];
  // A real folder can be searched on its own (TASK-000102); the search does not enter a link.
  const e = target.entry;
  const search: MenuAction[] =
    e.kind === "dir" && isUsable(e) && !e.symlink ? ["searchInFolder"] : [];
  return [...common, "rename", "duplicate", "trash", "cut", "copy", ...tail, ...search];
}

/** Labels shown in the menu. */
export const MENU_LABELS: Record<MenuAction, string> = {
  newFile: "New file",
  newFolder: "New folder",
  rename: "Rename",
  duplicate: "Duplicate",
  trash: "Move to trash",
  cut: "Cut",
  copy: "Copy",
  paste: "Paste",
  copyPath: "Copy path",
  copyRelativePath: "Copy relative path",
  reveal: "Reveal in file manager",
  openInTerminal: "Open in terminal",
  showHistory: "Show Git history",
  searchInFolder: "Search in folder…",
};

/** The keys shown beside menu entries (UX-14): those the tree answers to. */
export const MENU_HINTS: Partial<Record<MenuAction, string>> = {
  rename: "F2",
  trash: "Delete",
  cut: "Ctrl+X",
  copy: "Ctrl+C",
  paste: "Ctrl+V",
};

/** The menu label for `action`; trash names the count of several entries. */
export function menuLabel(action: MenuAction, target: MenuTarget): string {
  if (target.kind === "entries" && action === "trash")
    return `Move ${target.entries.length} items to trash`;
  if (target.kind === "entries" && action === "copyPath") return "Copy paths";
  if (target.kind === "entries" && action === "copyRelativePath") return "Copy relative paths";
  return MENU_LABELS[action];
}

/**
 * Why `source` cannot be moved into folder `target`, or null (AC-M3-35, REQ-EXP-11). A clash with an existing name
 * is refused by the backend (no overwrite).
 */
export function moveProblem(
  source: { path: string; isDir: boolean },
  target: string,
): string | null {
  if (source.path === target) return "A folder cannot be moved into itself.";
  if (source.isDir && isWithin(target, source.path))
    return "A folder cannot be moved into its own subfolder.";
  if (parentOf(source.path) === target) return "It is already in that folder.";
  return null;
}

/** Why `item` cannot be pasted into `target`, or null: a cut follows the move rules, a copy only refuses its own
 * subtree (into its own folder it gets a duplicate name) (AC-M3-36). */
function itemPasteProblem(mode: FileClipboard["mode"], item: FileItem, target: string) {
  if (mode === "cut") return moveProblem(item, target);
  if (item.isDir && isWithin(target, item.path)) return "A folder cannot be copied into itself.";
  return null;
}

/** Why the clipboard cannot be pasted into `target`, or null; with several entries the first entry that cannot be
 * pasted refuses the whole paste, so nothing is half done (T-INV-60). */
export function pasteProblem(clipboard: FileClipboard, target: string): string | null {
  for (const item of clipboard.items) {
    const problem = itemPasteProblem(clipboard.mode, item, target);
    if (problem) return problem;
  }
  return clipboard.items.length === 0 ? "Nothing to paste." : null;
}

/**
 * Why the entries cannot be moved into `target` together (a drag of a multi-selection), or null: the first refusal
 * (T-INV-60).
 */
export function movesProblem(items: readonly FileItem[], target: string): string | null {
  for (const item of items) {
    const problem = moveProblem(item, target);
    if (problem) return problem;
  }
  return null;
}

/** "README.md", or "3 items" for several (messages and questions). */
export function itemsName(names: readonly string[]): string {
  return names.length === 1 ? names[0]! : `${names.length} items`;
}

/** The absolute path for "Copy path": the root and the relative path, shown as text (AC-M3-37). */
export function absolutePath(root: string, rel: string): string {
  return rel === "" ? root : `${root.replace(/\/$/, "")}/${rel}`;
}

/** The first `max` names and how many more: "a.ts, b.ts, c.ts and 2 more" (notices and the trash question). */
export function listed(names: readonly string[], max = 3): string {
  const shown = names.slice(0, max).join(", ");
  return names.length > max ? `${shown} and ${names.length - max} more` : shown;
}
