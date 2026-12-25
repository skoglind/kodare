import { keyText } from "./shortcuts";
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
  | "showHistory"
  | "searchInFolder";

export interface FileItem {
  path: string;
  isDir: boolean;
}

/** Relative paths only, never the system clipboard; of a multi-selection the top-level entries. */
export interface FileClipboard {
  mode: "cut" | "copy";
  items: readonly FileItem[];
}

export type MenuTarget =
  | { kind: "entry"; entry: DirEntry }
  | { kind: "entries"; entries: readonly DirEntry[] }
  | { kind: "root" };

export function folderOf(target: MenuTarget): string {
  if (target.kind !== "entry") return "";
  const e = target.entry;
  return e.kind === "dir" && isUsable(e) ? e.path : parentOf(e.path);
}

/** Paste is always listed; the caller disables it when there is nothing to paste. */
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
  // The search does not enter a link.
  const e = target.entry;
  const search: MenuAction[] =
    e.kind === "dir" && isUsable(e) && !e.symlink ? ["searchInFolder"] : [];
  return [...common, "rename", "duplicate", "trash", "cut", "copy", ...tail, ...search];
}

/** At the project's root; the backend lists it last. */
export const KODARE_FOLDER = ".kodare";
const KODARE_PROMPTS = `${KODARE_FOLDER}/prompts`;

/**
 * What the project's `.kodare/` does not take: the search leaves it out, and the backend refuses to
 * change the folder itself, what lies directly in it and its prompts.
 */
export function refusedInKodare(target: MenuTarget): MenuAction[] {
  if (target.kind !== "entry" || !isWithin(target.entry.path, KODARE_FOLDER)) return [];
  const { path } = target.entry;
  const own =
    path === KODARE_FOLDER || parentOf(path) === KODARE_FOLDER || isWithin(path, KODARE_PROMPTS);
  return ["searchInFolder", ...(own ? (["rename", "duplicate", "trash", "cut"] as const) : [])];
}

const MENU_LABELS: Record<MenuAction, string> = {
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
  reveal: "Show in file manager",
  openInTerminal: "Open in terminal",
  showHistory: "Show history",
  searchInFolder: "Search in folder…",
};

export const MENU_HINTS: Partial<Record<MenuAction, string>> = {
  rename: "F2",
  trash: "Delete",
  cut: keyText("Mod+X"),
  copy: keyText("Mod+C"),
  paste: keyText("Mod+V"),
};

export function menuLabel(action: MenuAction, target: MenuTarget): string {
  if (target.kind === "entries" && action === "trash")
    return `Move ${target.entries.length} items to trash`;
  if (target.kind === "entries" && action === "copyPath") return "Copy paths";
  if (target.kind === "entries" && action === "copyRelativePath") return "Copy relative paths";
  return MENU_LABELS[action];
}

/** A clash with an existing name is refused by the backend. */
function moveProblem(source: { path: string; isDir: boolean }, target: string): string | null {
  if (source.path === target) return "A folder cannot be moved into itself.";
  if (source.isDir && isWithin(target, source.path))
    return "A folder cannot be moved into its own subfolder.";
  if (parentOf(source.path) === target) return "It is already in that folder.";
  return null;
}

/** A copy only refuses its own subtree: into its own folder it gets a duplicate name. */
function itemPasteProblem(mode: FileClipboard["mode"], item: FileItem, target: string) {
  if (mode === "cut") return moveProblem(item, target);
  if (item.isDir && isWithin(target, item.path)) return "A folder cannot be copied into itself.";
  return null;
}

/** The first entry that cannot be pasted refuses the whole paste, so nothing is half done. */
export function pasteProblem(clipboard: FileClipboard, target: string): string | null {
  for (const item of clipboard.items) {
    const problem = itemPasteProblem(clipboard.mode, item, target);
    if (problem) return problem;
  }
  return clipboard.items.length === 0 ? "Nothing to paste." : null;
}

export function movesProblem(items: readonly FileItem[], target: string): string | null {
  for (const item of items) {
    const problem = moveProblem(item, target);
    if (problem) return problem;
  }
  return null;
}

export function itemsName(names: readonly string[]): string {
  return names.length === 1 ? names[0]! : `${names.length} items`;
}

export function absolutePath(root: string, rel: string): string {
  return rel === "" ? root : `${root.replace(/\/$/, "")}/${rel}`;
}

export function listed(names: readonly string[], max = 3): string {
  const shown = names.slice(0, max).join(", ");
  return names.length > max ? `${shown} and ${names.length - max} more` : shown;
}

/** For what a copy could not hold: on Windows, and on some drives, Kodare can make no links. */
export function leftOutText(links: readonly string[]): string {
  const what = links.length === 1 ? "A link was" : `${links.length} links were`;
  return `${what} left out of the copy, as none can be made there: ${listed(links)}`;
}
