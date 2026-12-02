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
  | "focusClaude"
  | "focusPersonal"
  | "focusExplorer"
  | "focusDocuments"
  | "nextPanel"
  | "previousPanel"
  | "toggleFullscreen"
  | "fontBigger"
  | "fontSmaller"
  | "fontReset"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "newDocument"
  | "quickOpen"
  | "searchInFiles"
  | "openSettings"
  | "nextDecision"
  | "decisionInbox"
  | "documentsWindow"
  | DocumentAction;

/**
 * The document-tab actions (T-INV-64, DOC-09, D-197): their keys work only while the focus is in Documents (as Ctrl+S
 * always did), so a terminal keeps Ctrl+W, Ctrl+S and the rest. The command palette runs them on the active document.
 */
export type DocumentAction =
  | "saveDocument"
  | "saveDocumentAs"
  | "saveAllDocuments"
  | "closeDocument"
  | "reopenDocument"
  | "nextDocument"
  | "previousDocument"
  | "toggleEditMode";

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
  focusClaude: "Ctrl+Shift+T",
  // Panel focus (T-INV-56, UX-01, D-198): F6 / Shift+F6 cycle Explorer → Claude → Personal → Documents (as in GTK
  // applications and browsers); the keys for one panel are unbound by default (the command palette runs them).
  focusPersonal: "",
  focusExplorer: "",
  focusDocuments: "",
  nextPanel: "F6",
  previousPanel: "Shift+F6",
  toggleFullscreen: "F11",
  newDocument: "Ctrl+N",
  quickOpen: "Ctrl+P",
  searchInFiles: "Ctrl+Shift+H",
  openSettings: "Ctrl+,",
  fontBigger: "Ctrl+=",
  fontSmaller: "Ctrl+-",
  fontReset: "Ctrl+0",
  // The whole window (T-INV-73, UX-15, D-198): beside the terminal font keys, which stay. Ctrl+Alt, not Ctrl+Shift:
  // Shift+0 types "=" on Nordic layouts, so Ctrl+Shift+0 would be the terminal's Ctrl+=.
  zoomIn: "Ctrl+Alt+=",
  zoomOut: "Ctrl+Alt+-",
  zoomReset: "Ctrl+Alt+0",
  // Decisions (T-INV-48, WB-26, D-196): off by default — Kodare takes few keys from the terminals; Settings offers the
  // suggested keys (SUGGESTED_SHORTCUTS) with one click.
  nextDecision: "",
  decisionInbox: "",
  // The Documents window (TASK-000090): off by default like the Decision Inbox's (D-196); Settings suggests keys.
  documentsWindow: "",
  // Documents only (T-INV-64, D-197). Ctrl+Shift+S is Save all, so Save as is Ctrl+Alt+S (D-221); Ctrl+Shift+T, the
  // usual "reopen closed tab", focuses the Claude terminal here, so reopening is Ctrl+Shift+W.
  saveDocument: "Ctrl+S",
  saveDocumentAs: "Ctrl+Alt+S",
  saveAllDocuments: "Ctrl+Shift+S",
  closeDocument: "Ctrl+W",
  reopenDocument: "Ctrl+Shift+W",
  nextDocument: "Ctrl+PageDown",
  previousDocument: "Ctrl+PageUp",
  toggleEditMode: "Ctrl+Shift+E",
};

/** The actions whose keys work only while the focus is in Documents (T-INV-64). */
export const DOCUMENT_ACTIONS: ReadonlySet<ShortcutAction> = new Set<DocumentAction>([
  "saveDocument",
  "saveDocumentAs",
  "saveAllDocuments",
  "closeDocument",
  "reopenDocument",
  "nextDocument",
  "previousDocument",
  "toggleEditMode",
]);

export const isDocumentAction = (a: ShortcutAction | null): a is DocumentAction =>
  a !== null && DOCUMENT_ACTIONS.has(a);

/** Keys Settings suggests for a shortcut that is off by default (one click puts them in force). */
export const SUGGESTED_SHORTCUTS: Readonly<Partial<Record<ShortcutId, string>>> = {
  nextDecision: "Ctrl+Alt+N",
  decisionInbox: "Ctrl+Alt+I",
  documentsWindow: "Ctrl+Alt+D",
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
  focusClaude: "Focus the Claude Code terminal",
  focusPersonal: "Focus the Personal terminal",
  focusExplorer: "Focus the Explorer",
  focusDocuments: "Focus Documents",
  nextPanel: "Next panel",
  previousPanel: "Previous panel",
  toggleFullscreen: "Fullscreen",
  newDocument: "New document",
  quickOpen: "Quick open",
  searchInFiles: "Search in files (the Explorer)",
  openSettings: "Settings",
  fontBigger: "Terminal font bigger",
  fontSmaller: "Terminal font smaller",
  fontReset: "Terminal font reset",
  zoomIn: "Zoom in (every window)",
  zoomOut: "Zoom out (every window)",
  zoomReset: "Zoom to 100 %",
  nextDecision: "Open the next waiting decision",
  decisionInbox: "Open the Decision Inbox window",
  documentsWindow: "Open the Documents window",
  saveDocument: "Save the document",
  saveDocumentAs: "Save the document as…",
  saveAllDocuments: "Save all documents",
  closeDocument: "Close the document tab",
  reopenDocument: "Reopen the last closed tab",
  nextDocument: "Next document tab",
  previousDocument: "Previous document tab",
  toggleEditMode: "Switch between Edit and the document's view",
};

export type Bindings = Readonly<Record<ShortcutId, string>>;

/**
 * Actions whose keys reach the program when a terminal has the focus (DEC-000015 `ctrl_pn`, UX-05): Ctrl+N is
 * readline's next history line, and in a terminal it is rarely meant as a new document. Ctrl+P stays quick open
 * everywhere (D-032). The rule follows the action, whatever keys it has.
 */
export const TERMINAL_KEEPS: ReadonlySet<ShortcutAction> = new Set<ShortcutAction>(["newDocument"]);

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

/** The "+" form each "bigger" default also answers to (while it is the default). */
const PLUS_ALIASES: Partial<Record<ShortcutAction, string>> = {
  fontBigger: "Ctrl++",
  zoomIn: "Ctrl+Alt++",
};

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
  // The space bar's key is " "; Settings writes it as "Space" (keysOf, SET-04).
  const key = e.key === " " ? "space" : e.key.toLowerCase();
  return key === c.key.toLowerCase();
}

/** F1 … F24: the keys a shortcut may use without Ctrl, Alt or Meta (`settings::is_function_key`). */
export function isFunctionKey(key: string): boolean {
  return /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
}

/**
 * Why `keys` cannot be an action's shortcut, or null (mirrors `settings::shortcut_problem`, SET-04): a key without
 * Ctrl, Alt or Meta would be taken from every terminal and text field (a plain letter, Shift+B, Space); only F1–F24
 * may stand alone. "" (off) is fine.
 */
export function shortcutProblem(keys: string): string | null {
  if (keys === "") return null;
  const combo = parseKeys(keys);
  if (!combo) return "is not a shortcut such as Ctrl+Shift+B";
  if (combo.ctrl || combo.alt || combo.meta || isFunctionKey(combo.key)) return null;
  return "needs Ctrl, Alt or Meta (only F1 to F24 may be used alone)";
}

const ACTIONS = SHORTCUT_IDS.filter((id): id is ShortcutAction => id !== "selectProject");
const GLOBAL_ACTIONS = ACTIONS.filter((id) => !DOCUMENT_ACTIONS.has(id));
const DOCUMENT_ONLY = ACTIONS.filter(isDocumentAction);

/** The app-wide action of a key press (the window's handler); the document actions are not among them. */
export function matchShortcut(
  e: KeyLike,
  bindings: Bindings = shortcutStore.getState().bindings,
): ShortcutAction | null {
  return matchIn(GLOBAL_ACTIONS, e, bindings);
}

/** The document action of a key press in Documents (T-INV-64), or null. */
export function matchDocumentShortcut(
  e: KeyLike,
  bindings: Bindings = shortcutStore.getState().bindings,
): DocumentAction | null {
  return matchIn(DOCUMENT_ONLY, e, bindings);
}

function matchIn<A extends ShortcutAction>(
  actions: readonly A[],
  e: KeyLike,
  bindings: Bindings,
): A | null {
  for (const id of actions) {
    const keys = bindings[id];
    const combo = parseKeys(keys);
    if (combo && matches(e, combo)) return id;
    // "+" usually needs Shift: the default Ctrl+= also answers to Ctrl++ (REQ-TERM-14), Ctrl+Alt+= to Ctrl+Alt++.
    const plus = PLUS_ALIASES[id];
    if (plus && keys === DEFAULT_SHORTCUTS[id] && matches(e, parseKeys(plus)!)) return id;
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
