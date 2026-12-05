// The command palette's list (`>` in Ctrl+P; T-INV-56, UX-02, D-198): every configurable action with the keys in force
// (an action whose keys are off is still listed and can be run from here), then the keys that work only in one area —
// the terminals, the document editor, the Explorer — listed with their keys but not run from the palette.
import {
  DOCUMENTS_WINDOW_ACTIONS,
  SHORTCUT_IDS,
  SHORTCUT_NAMES,
  shortcutLabel,
  shortcutStore,
  type Bindings,
  type ShortcutAction,
} from "./shortcuts";

export interface PaletteCommand {
  /** What choosing it runs; null for keys that are only listed (they act where their area has the focus). */
  action: ShortcutAction | null;
  name: string;
  /** The keys in force ("" when off). */
  keys: string;
  /** Where listed-only keys work ("Terminal", "Editor", "Documents", "Explorer", "Documents window");
   * absent for Kodare's own actions. */
  area?: string;
}

/** Keys that are not configurable: what each area does with them (the README's tables). */
const AREA_KEYS: readonly (readonly [area: string, name: string, keys: string])[] = [
  ["Terminal", "Copy", "Ctrl+Shift+C, or Ctrl+C with text selected"],
  ["Terminal", "Paste", "Ctrl+Shift+V, Ctrl+V"],
  ["Terminal", "Find in the scrollback", "Ctrl+Shift+F"],
  ["Terminal", "New line in Claude Code's prompt", "Shift+Enter"],
  ["Terminal", "Open a link or a project file", "Ctrl+click"],
  ["Editor", "Find", "Ctrl+F"],
  ["Editor", "Find and replace", "Ctrl+H"],
  ["Editor", "Next / previous match", "F3 / Shift+F3"],
  ["Editor", "Go to line", "Ctrl+G"],
  ["Editor", "Open the commit of the caret's line (Git blame)", "Ctrl+Alt+B"],
  ["Documents", "Move the focused tab left / right", "Ctrl+Shift+Left / Right"],
  ["Explorer", "Rename", "F2"],
  ["Explorer", "Move to the trash", "Delete"],
  ["Explorer", "Cut / copy / paste files", "Ctrl+X / Ctrl+C / Ctrl+V"],
  ["Explorer", "Select every shown row", "Ctrl+A"],
  ["Explorer", "List the tree again", "F5"],
  ["Explorer", "Context menu", "Shift+F10"],
  ["Explorer", "Go to Search in files", "Ctrl+F"],
];

/** The palette's list with the keys in force. Quick open (the palette itself) and the tab digits are listed only. */
export function paletteCommands(
  bindings: Bindings = shortcutStore.getState().bindings,
): PaletteCommand[] {
  const own: PaletteCommand[] = SHORTCUT_IDS.map((id) =>
    id === "selectProject"
      ? { action: null, name: "Project tab 1 … 9", keys: shortcutLabel(id, bindings) }
      : DOCUMENTS_WINDOW_ACTIONS.has(id)
        ? // Listed only: it acts in the Documents window (TASK-000100).
          {
            action: null,
            name: SHORTCUT_NAMES[id],
            keys: shortcutLabel(id, bindings),
            area: "Documents window",
          }
        : {
            action: id === "quickOpen" ? null : id,
            name: id === "quickOpen" ? "Go to file (this list without >)" : SHORTCUT_NAMES[id],
            keys: shortcutLabel(id, bindings),
          },
  );
  return [...own, ...AREA_KEYS.map(([area, name, keys]) => ({ action: null, name, keys, area }))];
}

/** The commands whose name, keys or area contain every word of `query` (any case), in the list's order. */
export function filterCommands(
  list: readonly PaletteCommand[],
  query: string,
): readonly PaletteCommand[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return list;
  return list.filter((c) => {
    const text = `${c.name} ${c.keys} ${c.area ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
