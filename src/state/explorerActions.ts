// Explorer operations as pure rules (REQ-EXP-06..08, -11, -13..18; AC-M3-15, -35..-37): which context-menu entries
// apply, where New / Paste go, whether a move is allowed, and the in-app cut / copy clipboard (D-034).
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
  | "openInTerminal";

/** The in-app clipboard of one project: relative paths only, never the system clipboard (D-034). */
export interface FileClipboard {
  mode: "cut" | "copy";
  path: string;
  isDir: boolean;
}

/** What the menu was opened on: an entry, or the root / empty space. */
export type MenuTarget = { kind: "entry"; entry: DirEntry } | { kind: "root" };

/** The folder that New and Paste use: a directory itself, a file's folder, the root for empty space. */
export function folderOf(target: MenuTarget): string {
  if (target.kind === "root") return "";
  const e = target.entry;
  return e.kind === "dir" && isUsable(e) ? e.path : parentOf(e.path);
}

/** The menu entries for `target`, in menu order (AC-M3-15). Paste is always listed; the caller disables it when there
 * is nothing (usable) to paste (AC-M3-36). */
export function menuActions(target: MenuTarget): MenuAction[] {
  const common: MenuAction[] = ["newFile", "newFolder"];
  const tail: MenuAction[] = ["paste", "copyPath", "copyRelativePath", "reveal", "openInTerminal"];
  if (target.kind === "root") return [...common, ...tail];
  return [...common, "rename", "duplicate", "trash", "cut", "copy", ...tail];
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
};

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

/** Why the clipboard cannot be pasted into `target`, or null: a cut follows the move rules, a copy only refuses its
 * own subtree (into its own folder it gets a duplicate name) (AC-M3-36). */
export function pasteProblem(clipboard: FileClipboard, target: string): string | null {
  if (clipboard.mode === "cut") return moveProblem(clipboard, target);
  if (clipboard.isDir && isWithin(target, clipboard.path)) {
    return "A folder cannot be copied into itself.";
  }
  return null;
}

/** The absolute path for "Copy path": the root and the relative path, shown as text (AC-M3-37). */
export function absolutePath(root: string, rel: string): string {
  return rel === "" ? root : `${root.replace(/\/$/, "")}/${rel}`;
}
