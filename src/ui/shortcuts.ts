// Global keyboard shortcuts (AC-M1-02, -05, -06, -08, -11). App wires the matcher to window keydown. The keys are
// configurable (D-108): `keyboard.shortcuts` in the global settings overrides the defaults below per action ("" turns
// one off); `shortcutStore` holds the keys in force, set by the bootstrap from the settings.
//
// macOS (TASK-000122, PLAT-13) has a default table of its own (`MAC_SHORTCUTS`: Cmd where Linux has Ctrl, Cmd+1…9 for
// the project tabs — Option+digit types "¡" there —, Ctrl+Cmd+F for fullscreen), chosen at start (`IS_MAC`); Linux's
// table is unchanged. The keys are written the same way on both ("Meta+Shift+N"); macOS shows them with its symbols
// ("⇧⌘N", `displayKeys`).
import { createStore } from "zustand/vanilla";
import { IS_MAC } from "./platform";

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
  | "documentsTerminal"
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
  /** KeyboardEvent's; "AltGraph" is what tells AltGr apart where it arrives as Ctrl+Alt (Windows). */
  getModifierState?: (key: "AltGraph") => boolean;
}

/** Linux's defaults, in the order Settings lists them (also the Rust list `settings::SHORTCUT_IDS`). */
export const LINUX_SHORTCUTS: Readonly<Record<ShortcutId, string>> = {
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
  // The Documents window's terminal pane (TASK-000100): only in that window, so no terminal of the main window loses
  // the key; Ctrl+J as in other editors' panel toggle (in a shell it is only another Enter).
  documentsTerminal: "Ctrl+J",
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

/**
 * macOS's defaults (TASK-000122), in the same order: Linux's with Cmd for Ctrl, except where macOS has its own
 * convention or a Linux key does not work there —
 * - the project tabs: Cmd+1…9 (Option+digit types "¡™£"); previous / next: Cmd+Option+←/→ (no PageUp on a laptop);
 * - fullscreen: Ctrl+Cmd+F (F11 shows the desktop); search in files: Cmd+Shift+F (Cmd+F is the terminal's find);
 * - the whole window's zoom: Ctrl+Cmd+= / - / 0 (Option would change the typed "=" to "≠");
 * - Save as: Cmd+Shift+S and Save all: Cmd+Option+S, as in Mac apps;
 * - the document tabs: Ctrl+Tab / Ctrl+Shift+Tab, as in Mac apps' tab bars.
 * The menu bar binds none of these (`platform/macos/application.rs`).
 */
export const MAC_SHORTCUTS: Readonly<Record<ShortcutId, string>> = {
  openFolder: "Meta+Shift+N",
  previousProject: "Meta+Alt+ArrowLeft",
  nextProject: "Meta+Alt+ArrowRight",
  selectProject: "Meta",
  toggleExplorer: "Meta+Shift+B",
  toggleDocuments: "Meta+Shift+D",
  zoomTerminal: "Meta+Shift+Enter",
  focusClaude: "Meta+Shift+T",
  focusPersonal: "",
  focusExplorer: "",
  focusDocuments: "",
  nextPanel: "F6",
  previousPanel: "Shift+F6",
  toggleFullscreen: "Ctrl+Meta+F",
  newDocument: "Meta+N",
  quickOpen: "Meta+P",
  searchInFiles: "Meta+Shift+F",
  openSettings: "Meta+,",
  fontBigger: "Meta+=",
  fontSmaller: "Meta+-",
  fontReset: "Meta+0",
  zoomIn: "Ctrl+Meta+=",
  zoomOut: "Ctrl+Meta+-",
  zoomReset: "Ctrl+Meta+0",
  nextDecision: "",
  decisionInbox: "",
  documentsWindow: "",
  documentsTerminal: "Meta+J",
  saveDocument: "Meta+S",
  saveDocumentAs: "Meta+Shift+S",
  saveAllDocuments: "Meta+Alt+S",
  closeDocument: "Meta+W",
  reopenDocument: "Meta+Shift+W",
  nextDocument: "Ctrl+Tab",
  previousDocument: "Ctrl+Shift+Tab",
  toggleEditMode: "Meta+Shift+E",
};

/** The default table of a platform. */
export const defaultShortcuts = (mac: boolean): Readonly<Record<ShortcutId, string>> =>
  mac ? MAC_SHORTCUTS : LINUX_SHORTCUTS;

/** The defaults in force: this platform's (chosen at start). */
export const DEFAULT_SHORTCUTS: Readonly<Record<ShortcutId, string>> = defaultShortcuts(IS_MAC);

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

/** Keys Settings suggests for a shortcut that is off by default (one click puts them in force); macOS's: Cmd+Option. */
export const suggestedShortcuts = (mac: boolean): Readonly<Partial<Record<ShortcutId, string>>> =>
  mac
    ? { nextDecision: "Meta+Alt+N", decisionInbox: "Meta+Alt+I", documentsWindow: "Meta+Alt+D" }
    : { nextDecision: "Ctrl+Alt+N", decisionInbox: "Ctrl+Alt+I", documentsWindow: "Ctrl+Alt+D" };

/** This platform's suggested keys. */
export const SUGGESTED_SHORTCUTS: Readonly<Partial<Record<ShortcutId, string>>> =
  suggestedShortcuts(IS_MAC);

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
  documentsTerminal: "Show or hide the Documents window's terminal",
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
 * everywhere (D-032). The rule follows the action, whatever keys it has. None on macOS (TASK-000122): its defaults
 * use Cmd, which never reaches a terminal's program, so Cmd+N is a new document there too.
 */
export const terminalKeeps = (mac: boolean): ReadonlySet<ShortcutAction> =>
  new Set<ShortcutAction>(mac ? [] : ["newDocument"]);

/** This platform's [`terminalKeeps`]. */
export const TERMINAL_KEEPS: ReadonlySet<ShortcutAction> = terminalKeeps(IS_MAC);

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

/** The "+" form each "bigger" default also answers to (while it is the default): "Ctrl+=" → "Ctrl++". */
const plusAlias = (keys: string): string | undefined =>
  keys.endsWith("+=") ? `${keys.slice(0, -1)}+` : undefined;

/** The actions whose default has a "+" form. */
const PLUS_ACTIONS: ReadonlySet<ShortcutAction> = new Set<ShortcutAction>(["fontBigger", "zoomIn"]);

/** The key a digit or symbol is typed with on a US layout (`KeyboardEvent.code`), for Option combinations on macOS. */
const CODE_OF: Readonly<Record<string, string>> = {
  "=": "Equal",
  "-": "Minus",
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  ";": "Semicolon",
  "'": "Quote",
  "[": "BracketLeft",
  "]": "BracketRight",
  "\\": "Backslash",
  "`": "Backquote",
};

/** The physical key of a digit or symbol `key` ("Digit1", "Equal"), or undefined. */
const codeOf = (key: string): string | undefined =>
  /^[0-9]$/.test(key) ? `Digit${key}` : CODE_OF[key];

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

/**
 * Whether the event is `c`. A symbol bound without Shift matches with Shift too (it may need Shift to be typed). On
 * macOS (`mac`) Option changes the character a digit or symbol types ("¡" for Option+1): with Option the physical key
 * counts too.
 */
function matches(e: KeyLike, c: Combo, mac = false): boolean {
  if (e.ctrlKey !== c.ctrl || e.altKey !== c.alt || e.metaKey !== c.meta) return false;
  // Windows (TASK-000132): AltGr arrives as Ctrl+Alt. A character typed with it — "}" on a Nordic AltGr+0, "ś" on a
  // Polish AltGr+S — is text, never a Ctrl+Alt shortcut (Linux's AltGr is no Ctrl+Alt; macOS has none).
  if (c.ctrl && c.alt && e.getModifierState?.("AltGraph")) return false;
  const symbol = c.key.length === 1 && !/^[a-z0-9]$/i.test(c.key);
  if (e.shiftKey !== c.shift && !(symbol && !c.shift)) return false;
  if (/^[a-z]$/i.test(c.key)) return isLetter(e, c.key.toLowerCase());
  if (mac && c.alt && c.key.length === 1 && e.key !== c.key) {
    const code = codeOf(c.key);
    return code !== undefined && e.code === code;
  }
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

/** The actions of the Documents window only (TASK-000100): the main window never takes their keys. */
export const DOCUMENTS_WINDOW_ACTIONS: ReadonlySet<ShortcutAction> = new Set<ShortcutAction>([
  "documentsTerminal",
]);

const ACTIONS = SHORTCUT_IDS.filter((id): id is ShortcutAction => id !== "selectProject");
const GLOBAL_ACTIONS = ACTIONS.filter(
  (id) => !DOCUMENT_ACTIONS.has(id) && !DOCUMENTS_WINDOW_ACTIONS.has(id),
);
const WINDOW_ONLY = ACTIONS.filter((id) => DOCUMENTS_WINDOW_ACTIONS.has(id));
const DOCUMENT_ONLY = ACTIONS.filter(isDocumentAction);

/** The app-wide action of a key press (the window's handler); the document actions are not among them. */
export function matchShortcut(
  e: KeyLike,
  bindings: Bindings = shortcutStore.getState().bindings,
  mac: boolean = IS_MAC,
): ShortcutAction | null {
  return matchIn(GLOBAL_ACTIONS, e, bindings, mac);
}

/** The document action of a key press in Documents (T-INV-64), or null. */
export function matchDocumentShortcut(
  e: KeyLike,
  bindings: Bindings = shortcutStore.getState().bindings,
  mac: boolean = IS_MAC,
): DocumentAction | null {
  return matchIn(DOCUMENT_ONLY, e, bindings, mac);
}

/** The Documents window's own action of a key press (TASK-000100), or null. */
export function matchDocumentsWindowShortcut(
  e: KeyLike,
  bindings: Bindings = shortcutStore.getState().bindings,
  mac: boolean = IS_MAC,
): ShortcutAction | null {
  return matchIn(WINDOW_ONLY, e, bindings, mac);
}

function matchIn<A extends ShortcutAction>(
  actions: readonly A[],
  e: KeyLike,
  bindings: Bindings,
  mac: boolean,
): A | null {
  for (const id of actions) {
    const keys = bindings[id];
    const combo = parseKeys(keys);
    if (combo && matches(e, combo, mac)) return id;
    // "+" usually needs Shift: the default Ctrl+= also answers to Ctrl++ (REQ-TERM-14), Ctrl+Alt+= to Ctrl+Alt++.
    const plus = PLUS_ACTIONS.has(id) ? plusAlias(keys) : undefined;
    if (plus && keys === defaultShortcuts(mac)[id] && matches(e, parseKeys(plus)!, mac)) return id;
  }
  return null;
}

/**
 * The project tab the event selects (D-104), 0-based: `selectProject`'s modifiers and a digit 1–9; null for any other
 * key. The typed character must be the digit, so AltGr combinations ("@" on Nordic layouts) are not taken. On macOS
 * with Option in the modifiers the physical digit key counts (Option+1 types "¡"; macOS has no AltGr).
 */
export function projectSlot(
  e: KeyLike,
  bindings: Bindings = shortcutStore.getState().bindings,
  mac: boolean = IS_MAC,
): number | null {
  const mods = parseKeys(bindings.selectProject, true);
  if (!mods) return null;
  const digit = /^[1-9]$/.test(e.key)
    ? e.key
    : mac && mods.alt
      ? /^Digit([1-9])$/.exec(e.code ?? "")?.[1]
      : undefined;
  if (digit === undefined) return null;
  if (e.ctrlKey !== mods.ctrl || e.altKey !== mods.alt || e.metaKey !== mods.meta) return null;
  if (e.shiftKey !== mods.shift) return null;
  return Number(digit) - 1;
}

/** macOS's modifier symbols, in its order (Control, Option, Shift, Command). */
const MAC_MODIFIERS: readonly [string, string][] = [
  ["Ctrl", "⌃"],
  ["Alt", "⌥"],
  ["Shift", "⇧"],
  ["Meta", "⌘"],
];

/** macOS's symbols for named keys. */
const MAC_KEYS: Readonly<Record<string, string>> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Enter: "↩",
  Tab: "⇥",
  Backspace: "⌫",
  Delete: "⌦",
  Escape: "⎋",
  PageUp: "⇞",
  PageDown: "⇟",
  Home: "↖",
  End: "↘",
};

/**
 * Keys as the user reads them: as written on Linux ("Ctrl+Shift+B"); on macOS with its symbols in its order ("⇧⌘B",
 * "⌃⌘F", "⌥⌘←"). `modifiersOnly`: `keys` are modifiers alone (`selectProject`).
 */
export function displayKeys(keys: string, mac: boolean = IS_MAC, modifiersOnly = false): string {
  if (!mac || keys === "") return keys;
  const parts = keys.endsWith("++") ? [...keys.slice(0, -2).split("+"), "+"] : keys.split("+");
  const key = modifiersOnly ? "" : (parts.pop() ?? "");
  const mods = new Set(parts);
  const symbols = MAC_MODIFIERS.filter(([name]) => mods.has(name))
    .map(([, symbol]) => symbol)
    .join("");
  return `${symbols}${MAC_KEYS[key] ?? key}`;
}

/** The shortcut that selects project tab `index` (0-based), or null past the ninth or when it is off. */
export function projectSlotLabel(
  index: number,
  bindings: Bindings = shortcutStore.getState().bindings,
  mac: boolean = IS_MAC,
): string | null {
  if (index >= 9 || !parseKeys(bindings.selectProject, true)) return null;
  return mac
    ? `${displayKeys(bindings.selectProject, true, true)}${index + 1}`
    : `${bindings.selectProject}+${index + 1}`;
}

/** Human-readable keys of a shortcut, for tooltips ("" when it is off). */
export function shortcutLabel(
  id: ShortcutId,
  bindings: Bindings = shortcutStore.getState().bindings,
  mac: boolean = IS_MAC,
): string {
  const keys = bindings[id];
  if (id !== "selectProject" || keys === "") return displayKeys(keys, mac);
  return mac ? `${displayKeys(keys, true, true)}1…9` : `${keys}+1…9`;
}

/**
 * The keys of a key press, as Settings records a new shortcut ("Ctrl+Shift+B"); null for a modifier alone. On macOS
 * with Option the physical letter, digit or symbol key is recorded (Option+S types "ß"; Option+E is a dead key).
 */
export function keysOf(e: KeyLike, mac: boolean = IS_MAC): string | null {
  const physical = mac && e.altKey ? physicalKey(e.code) : undefined;
  if (
    physical === undefined &&
    ["Control", "Shift", "Alt", "Meta", "AltGraph", "OS", "Dead", "Unidentified"].includes(e.key)
  )
    return null;
  const key =
    physical ?? (e.key === " " ? "Space" : /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : e.key);
  const mods = [e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt", e.metaKey && "Meta"];
  return [...mods.filter(Boolean), key].join("+");
}

/** The letter, digit or symbol of a physical key (`KeyS` → "S", `Digit1` → "1", `Equal` → "="), or undefined. */
function physicalKey(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter) return letter;
  const digit = /^Digit([0-9])$/.exec(code)?.[1];
  if (digit) return digit;
  return Object.entries(CODE_OF).find(([, c]) => c === code)?.[0];
}

/** The modifiers of a key press ("Ctrl+Alt"), for `selectProject`; null without any. */
export function modifiersOf(e: KeyLike): string | null {
  const mods = [e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt", e.metaKey && "Meta"];
  const text = mods.filter(Boolean).join("+");
  return text === "" ? null : text;
}
