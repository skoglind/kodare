// Global keyboard shortcuts (AC-M1-02, -05, -06, -08, -11). App wires the matcher to window keydown. The keys are
// configurable (D-108): `keyboard.shortcuts` in the global settings overrides the defaults below per action ("" turns
// one off); `shortcutStore` holds the keys in force, set by the bootstrap from the settings.
import { createStore } from "zustand/vanilla";

export type ShortcutAction =
  | "toggleExplorer"
  | "toggleDocuments"
  | "openFolder"
  | "previousProject"
  | "nextProject"
  | "zoomTerminal"
  | "toggleFullscreen"
  | "fontBigger"
  | "fontSmaller"
  | "fontReset"
  | "newDocument"
  | "quickOpen"
  | "openSettings";

/** Every configurable shortcut: the actions, and Alt+1 … 9 (`selectProject`: its modifiers, the digit added). */
export type ShortcutId = ShortcutAction | "selectProject";

export interface KeyLike {
  key: string;
  /** Physical key, for layouts whose letters are not Latin (Ctrl+N on a Cyrillic layout is still KeyN). */
  code?: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** The defaults, in the order Settings lists them (also the Rust list `settings::SHORTCUT_IDS`). */
export const DEFAULT_SHORTCUTS: Readonly<Record<ShortcutId, string>> = {
  openFolder: "Ctrl+Shift+N",
  previousProject: "Ctrl+Shift+PageUp",
  nextProject: "Ctrl+Shift+PageDown",
  selectProject: "Alt",
  toggleExplorer: "Ctrl+Shift+B",
  toggleDocuments: "Ctrl+Shift+D",
  zoomTerminal: "Ctrl+Shift+Enter",
  toggleFullscreen: "F11",
  newDocument: "Ctrl+N",
  quickOpen: "Ctrl+P",
  openSettings: "Ctrl+,",
  fontBigger: "Ctrl+=",
  fontSmaller: "Ctrl+-",
  fontReset: "Ctrl+0",
};

export const SHORTCUT_IDS = Object.keys(DEFAULT_SHORTCUTS) as ShortcutId[];

/** What each shortcut does, for Settings. */
export const SHORTCUT_NAMES: Readonly<Record<ShortcutId, string>> = {
  openFolder: "Open a folder as a project",
  previousProject: "Previous project tab",
  nextProject: "Next project tab",
  selectProject: "Project tab 1 … 9 (modifiers; the digit is added)",
  toggleExplorer: "Show or hide the Explorer",
  toggleDocuments: "Show or hide Documents",
  zoomTerminal: "Zoom the focused terminal",
  toggleFullscreen: "Fullscreen",
  newDocument: "New document",
  quickOpen: "Quick open",
  openSettings: "Settings",
  fontBigger: "Terminal font bigger",
  fontSmaller: "Terminal font smaller",
  fontReset: "Terminal font reset",
};

export type Bindings = Readonly<Record<ShortcutId, string>>;

export const shortcutStore = createStore<{ bindings: Bindings }>(() => ({
  bindings: DEFAULT_SHORTCUTS,
}));

/** Applies the settings' overrides (unknown actions ignored). */
export function setShortcutOverrides(overrides: Readonly<Record<string, string>>): void {
  const bindings = { ...DEFAULT_SHORTCUTS };
  for (const id of SHORTCUT_IDS) {
    const keys = overrides[id];
    if (typeof keys === "string") bindings[id] = keys;
  }
  const now = shortcutStore.getState().bindings;
  if (SHORTCUT_IDS.some((id) => now[id] !== bindings[id])) shortcutStore.setState({ bindings });
}

interface Combo {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  /** "" for modifiers only. */
  key: string;
}

const MODIFIERS = ["Ctrl", "Shift", "Alt", "Meta"] as const;

/** "Ctrl+Shift+B" → its modifiers and key ("Ctrl++" is Ctrl and "+"); null when it is not such a text. */
export function parseKeys(keys: string, modifiersOnly = false): Combo | null {
  if (keys === "") return null;
  const parts = keys.endsWith("++") ? [...keys.slice(0, -2).split("+"), "+"] : keys.split("+");
  const key = modifiersOnly ? "" : (parts.pop() ?? "");
  if (!modifiersOnly && key === "") return null;
  const mods = new Set(parts.filter((p) => p !== ""));
  if ([...mods].some((m) => !(MODIFIERS as readonly string[]).includes(m))) return null;
  if (modifiersOnly && mods.size === 0) return null;
  return {
    ctrl: mods.has("Ctrl"),
    shift: mods.has("Shift"),
    alt: mods.has("Alt"),
    meta: mods.has("Meta"),
    key,
  };
}

/**
 * Whether the key is `letter`: by its character, or — only when the character is not a Latin letter (Cyrillic,
 * Greek, …) — by the physical key. On Dvorak the physical N key types "b", which must stay Ctrl+B for the shell
 * (F-T-M3-07-02).
 */
export function isLetter(e: KeyLike, letter: string): boolean {
  const key = e.key.toLowerCase();
  if (key === letter) return true;
  return !/^[a-z]$/.test(key) && e.code === `Key${letter.toUpperCase()}`;
}

/** Whether the event is `c`. A symbol bound without Shift matches with Shift too (it may need Shift to be typed). */
function matches(e: KeyLike, c: Combo): boolean {
  if (e.ctrlKey !== c.ctrl || e.altKey !== c.alt || e.metaKey !== c.meta) return false;
  const symbol = c.key.length === 1 && !/^[a-z0-9]$/i.test(c.key);
  if (e.shiftKey !== c.shift && !(symbol && !c.shift)) return false;
  if (/^[a-z]$/i.test(c.key)) return isLetter(e, c.key.toLowerCase());
  if (c.key.length === 1) return e.key === c.key;
  return e.key.toLowerCase() === c.key.toLowerCase();
}

const ACTIONS = SHORTCUT_IDS.filter((id): id is ShortcutAction => id !== "selectProject");

export function matchShortcut(
  e: KeyLike,
  bindings: Bindings = shortcutStore.getState().bindings,
): ShortcutAction | null {
  for (const id of ACTIONS) {
    const keys = bindings[id];
    const combo = parseKeys(keys);
    if (combo && matches(e, combo)) return id;
    // "+" usually needs Shift: the default Ctrl+= also answers to Ctrl++ (REQ-TERM-14).
    if (
      id === "fontBigger" &&
      keys === DEFAULT_SHORTCUTS.fontBigger &&
      matches(e, parseKeys("Ctrl++")!)
    )
      return id;
  }
  return null;
}

/**
 * The project tab the event selects (D-104), 0-based: `selectProject`'s modifiers and a digit 1–9; null for any other
 * key. The typed character must be the digit, so AltGr combinations ("@" on Nordic layouts) are not taken.
 */
export function projectSlot(
  e: KeyLike,
  bindings: Bindings = shortcutStore.getState().bindings,
): number | null {
  const mods = parseKeys(bindings.selectProject, true);
  if (!mods || !/^[1-9]$/.test(e.key)) return null;
  if (e.ctrlKey !== mods.ctrl || e.altKey !== mods.alt || e.metaKey !== mods.meta) return null;
  if (e.shiftKey !== mods.shift) return null;
  return Number(e.key) - 1;
}

/** The shortcut that selects project tab `index` (0-based), or null past the ninth or when it is off. */
export function projectSlotLabel(
  index: number,
  bindings: Bindings = shortcutStore.getState().bindings,
): string | null {
  return index < 9 && parseKeys(bindings.selectProject, true)
    ? `${bindings.selectProject}+${index + 1}`
    : null;
}

/** Human-readable keys of a shortcut, for tooltips ("" when it is off). */
export function shortcutLabel(
  id: ShortcutId,
  bindings: Bindings = shortcutStore.getState().bindings,
): string {
  return id === "selectProject" && bindings[id] !== "" ? `${bindings[id]}+1…9` : bindings[id];
}

/** The keys of a key press, as Settings records a new shortcut ("Ctrl+Shift+B"); null for a modifier alone. */
export function keysOf(e: KeyLike): string | null {
  if (["Control", "Shift", "Alt", "Meta", "AltGraph", "OS", "Dead", "Unidentified"].includes(e.key))
    return null;
  const key = e.key === " " ? "Space" : /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : e.key;
  const mods = [e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt", e.metaKey && "Meta"];
  return [...mods.filter(Boolean), key].join("+");
}

/** The modifiers of a key press ("Ctrl+Alt"), for `selectProject`; null without any. */
export function modifiersOf(e: KeyLike): string | null {
  const mods = [e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt", e.metaKey && "Meta"];
  const text = mods.filter(Boolean).join("+");
  return text === "" ? null : text;
}
