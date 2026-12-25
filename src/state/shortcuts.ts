// `keyboard.shortcuts` in the settings overrides the defaults per action ("" turns one off).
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
  | "restartShell"
  | "clearTerminal"
  | "focusExplorer"
  | "focusDocuments"
  | "showFiles"
  | "showWorkspace"
  | "showTasks"
  | "showDecisions"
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
  | "shortcutList"
  | "searchInFiles"
  | "openSettings"
  | "nextDecision"
  | "decisionInbox"
  | "documentsWindow"
  | "usageRules"
  | DocumentAction;

/**
 * These keys work only while the focus is in Documents, so a terminal keeps Ctrl+W, Ctrl+S and the
 * rest.
 */
export type DocumentAction =
  | "saveDocument"
  | "saveDocumentAs"
  | "saveAllDocuments"
  | "closeDocument"
  | "nextDocument"
  | "previousDocument"
  | "toggleEditMode";

/** `selectProject` is its modifiers only, the digit 1 … 9 added. */
export type ShortcutId = ShortcutAction | "selectProject";

export interface KeyLike {
  key: string;
  /** Physical key, for layouts whose letters are not Latin. */
  code?: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** "AltGraph" tells AltGr apart where it arrives as Ctrl+Alt (Windows). */
  getModifierState?: (key: "AltGraph") => boolean;
}

/** In the order Settings lists them; the Rust list `settings::SHORTCUT_IDS` is the same. */
export const LINUX_SHORTCUTS: Readonly<Record<ShortcutId, string>> = {
  openFolder: "Ctrl+Shift+N",
  previousProject: "Ctrl+Shift+PageUp",
  nextProject: "Ctrl+Shift+PageDown",
  selectProject: "Alt",
  toggleExplorer: "Ctrl+Shift+B",
  toggleDocuments: "Ctrl+Shift+D",
  zoomTerminal: "Ctrl+Shift+Enter",
  focusClaude: "Ctrl+Shift+T",
  focusPersonal: "",
  restartShell: "",
  clearTerminal: "",
  focusExplorer: "",
  focusDocuments: "",
  showFiles: "",
  showWorkspace: "",
  showTasks: "",
  showDecisions: "",
  nextPanel: "F6",
  previousPanel: "Shift+F6",
  toggleFullscreen: "F11",
  newDocument: "Ctrl+N",
  quickOpen: "Ctrl+P",
  shortcutList: "",
  searchInFiles: "Ctrl+Shift+H",
  openSettings: "Ctrl+,",
  fontBigger: "Ctrl+=",
  fontSmaller: "Ctrl+-",
  fontReset: "Ctrl+0",
  // Not Ctrl+Shift: Shift+0 types "=" on Nordic layouts, so Ctrl+Shift+0 would be the terminal's
  // Ctrl+=.
  zoomIn: "Ctrl+Alt+=",
  zoomOut: "Ctrl+Alt+-",
  zoomReset: "Ctrl+Alt+0",
  nextDecision: "Ctrl+Alt+N",
  // Off by default: Kodare takes few keys from the terminals.
  decisionInbox: "",
  documentsWindow: "",
  usageRules: "",
  // Ctrl+Shift+S is Save all.
  saveDocument: "Ctrl+S",
  saveDocumentAs: "Ctrl+Alt+S",
  saveAllDocuments: "Ctrl+Shift+S",
  closeDocument: "Ctrl+W",
  nextDocument: "Ctrl+PageDown",
  previousDocument: "Ctrl+PageUp",
  toggleEditMode: "Ctrl+Shift+E",
};

/**
 * Linux's with Cmd for Ctrl, except where macOS has its own convention or the key does not work:
 * Option+digit types "¡™£", Option+"=" types "≠", F11 shows the desktop, a laptop has no PageUp.
 * The menu bar binds none of these (platform/macos/application.rs).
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
  restartShell: "",
  clearTerminal: "",
  focusExplorer: "",
  focusDocuments: "",
  showFiles: "",
  showWorkspace: "",
  showTasks: "",
  showDecisions: "",
  nextPanel: "F6",
  previousPanel: "Shift+F6",
  toggleFullscreen: "Ctrl+Meta+F",
  newDocument: "Meta+N",
  quickOpen: "Meta+P",
  shortcutList: "",
  searchInFiles: "Meta+Shift+F",
  openSettings: "Meta+,",
  fontBigger: "Meta+=",
  fontSmaller: "Meta+-",
  fontReset: "Meta+0",
  zoomIn: "Ctrl+Meta+=",
  zoomOut: "Ctrl+Meta+-",
  zoomReset: "Ctrl+Meta+0",
  nextDecision: "Meta+Alt+N",
  decisionInbox: "",
  documentsWindow: "",
  usageRules: "",
  saveDocument: "Meta+S",
  saveDocumentAs: "Meta+Shift+S",
  saveAllDocuments: "Meta+Alt+S",
  closeDocument: "Meta+W",
  nextDocument: "Ctrl+Tab",
  previousDocument: "Ctrl+Shift+Tab",
  toggleEditMode: "Meta+Shift+E",
};

const defaultShortcuts = (mac: boolean): Readonly<Record<ShortcutId, string>> =>
  mac ? MAC_SHORTCUTS : LINUX_SHORTCUTS;

export const DEFAULT_SHORTCUTS: Readonly<Record<ShortcutId, string>> = defaultShortcuts(IS_MAC);

const DOCUMENT_ACTIONS: ReadonlySet<ShortcutAction> = new Set<DocumentAction>([
  "saveDocument",
  "saveDocumentAs",
  "saveAllDocuments",
  "closeDocument",
  "nextDocument",
  "previousDocument",
  "toggleEditMode",
]);

export const isDocumentAction = (a: ShortcutAction | null): a is DocumentAction =>
  a !== null && DOCUMENT_ACTIONS.has(a);

/** For shortcuts that are off by default. Not Ctrl+Alt+D: GNOME shows the desktop with it. */
const suggestedShortcuts = (mac: boolean): Readonly<Partial<Record<ShortcutId, string>>> =>
  mac
    ? { decisionInbox: "Meta+Alt+I", documentsWindow: "Meta+Alt+O" }
    : { decisionInbox: "Ctrl+Alt+I", documentsWindow: "Ctrl+Alt+O" };

export const SUGGESTED_SHORTCUTS: Readonly<Partial<Record<ShortcutId, string>>> =
  suggestedShortcuts(IS_MAC);

export const SHORTCUT_IDS = Object.keys(DEFAULT_SHORTCUTS) as ShortcutId[];

const SHORTCUT_NAMES: Readonly<Record<ShortcutId, string>> = {
  openFolder: "Open a folder as a project",
  previousProject: "Previous project tab",
  nextProject: "Next project tab",
  selectProject: "Project tab 1 … 9 (set the keys before the digit)",
  toggleExplorer: "Show or hide the Explorer",
  toggleDocuments: "Show or hide Documents",
  zoomTerminal: "Zoom the focused terminal",
  focusClaude: "Focus the agent's terminal",
  focusPersonal: "Focus the Personal terminal",
  restartShell: "Restart shell (the terminal last used)",
  clearTerminal: "Clear (the terminal last used)",
  focusExplorer: "Focus the Explorer",
  focusDocuments: "Focus Documents",
  showFiles: "Show Files",
  showWorkspace: "Show Widgets",
  showTasks: "Show Tasks",
  showDecisions: "Show Decisions",
  nextPanel: "Next panel",
  previousPanel: "Previous panel",
  toggleFullscreen: "Fullscreen",
  newDocument: "New document",
  quickOpen: "Quick open",
  shortcutList: "Keyboard shortcuts and commands",
  searchInFiles: "Search in files",
  openSettings: "Settings",
  fontBigger: "Terminal font bigger",
  fontSmaller: "Terminal font smaller",
  fontReset: "Terminal font reset",
  zoomIn: "Zoom in (every window)",
  zoomOut: "Zoom out (every window)",
  zoomReset: "Zoom to 100 %",
  nextDecision: "Go to the next open decision",
  decisionInbox: "Open the Decision Inbox window",
  documentsWindow: "Open the Documents window",
  usageRules: "Usage rules",
  saveDocument: "Save the document",
  saveDocumentAs: "Save the document as…",
  saveAllDocuments: "Save all documents",
  closeDocument: "Close the document tab",
  nextDocument: "Next document tab",
  previousDocument: "Previous document tab",
  toggleEditMode: "Switch between Edit and the document's view",
};

/** With the name of the agent it is about. */
export const shortcutName = (id: ShortcutId, agent: string): string =>
  id === "focusClaude" ? `Focus the ${agent} terminal` : SHORTCUT_NAMES[id];

export type Bindings = Readonly<Record<ShortcutId, string>>;

/**
 * These keys reach the program when a terminal has the focus: Ctrl+N is readline's next history
 * line. The rule follows the action, whatever keys it has. None on macOS: Cmd never reaches a
 * terminal's program.
 */
const terminalKeeps = (mac: boolean): ReadonlySet<ShortcutAction> =>
  new Set<ShortcutAction>(mac ? [] : ["newDocument"]);

export const TERMINAL_KEEPS: ReadonlySet<ShortcutAction> = terminalKeeps(IS_MAC);

export const shortcutStore = createStore<{ bindings: Bindings }>(() => ({
  bindings: DEFAULT_SHORTCUTS,
}));

/** The defaults with the user's own keys over them. */
export function bindingsWith(overrides: Readonly<Record<string, string>>): Bindings {
  const bindings = { ...DEFAULT_SHORTCUTS };
  for (const id of SHORTCUT_IDS) {
    const keys = overrides[id];
    if (typeof keys === "string") bindings[id] = keys;
  }
  // It got its default after users had chosen keys: what they gave these keys to keeps them.
  const taken = SHORTCUT_IDS.some(
    (id) => id !== "nextDecision" && bindings[id] === DEFAULT_SHORTCUTS.nextDecision,
  );
  if (taken && overrides.nextDecision === undefined) bindings.nextDecision = "";
  return bindings;
}

export function setShortcutOverrides(overrides: Readonly<Record<string, string>>): void {
  const bindings = bindingsWith(overrides);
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

/** "Ctrl+=" → "Ctrl++", while it is the default. */
const plusAlias = (keys: string): string | undefined =>
  keys.endsWith("+=") ? `${keys.slice(0, -1)}+` : undefined;

const PLUS_ACTIONS: ReadonlySet<ShortcutAction> = new Set<ShortcutAction>(["fontBigger", "zoomIn"]);

/** On a US layout (`KeyboardEvent.code`), for Option combinations on macOS. */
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

const codeOf = (key: string): string | undefined =>
  /^[0-9]$/.test(key) ? `Digit${key}` : CODE_OF[key];

/** "Ctrl++" is Ctrl and "+"; null when it is not such a text. */
function parseKeys(keys: string, modifiersOnly = false): Combo | null {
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
 * By the physical key only when the character is not a Latin letter (Cyrillic, Greek): on Dvorak
 * the physical N key types "b", which must stay Ctrl+B for the shell.
 */
function isLetter(e: KeyLike, letter: string): boolean {
  const key = e.key.toLowerCase();
  if (key === letter) return true;
  return !/^[a-z]$/.test(key) && e.code === `Key${letter.toUpperCase()}`;
}

/**
 * A symbol bound without Shift matches with Shift too (it may need Shift to be typed). On macOS
 * Option changes the character a digit or symbol types, so with Option the physical key counts too.
 */
function matches(e: KeyLike, c: Combo, mac = false): boolean {
  if (e.ctrlKey !== c.ctrl || e.altKey !== c.alt || e.metaKey !== c.meta) return false;
  // Windows: AltGr arrives as Ctrl+Alt. A character typed with it ("}" on a Nordic layout, "ś" on a
  // Polish one) is text, never a shortcut.
  if (c.ctrl && c.alt && e.getModifierState?.("AltGraph")) return false;
  const symbol = c.key.length === 1 && !/^[a-z0-9]$/i.test(c.key);
  if (e.shiftKey !== c.shift && !(symbol && !c.shift)) return false;
  if (/^[a-z]$/i.test(c.key)) return isLetter(e, c.key.toLowerCase());
  if (mac && c.alt && c.key.length === 1 && e.key !== c.key) {
    const code = codeOf(c.key);
    return code !== undefined && e.code === code;
  }
  if (c.key.length === 1) return e.key === c.key;
  // The space bar's key is " "; Settings writes it as "Space".
  const key = e.key === " " ? "space" : e.key.toLowerCase();
  return key === c.key.toLowerCase();
}

/** The same as `settings::is_function_key`. */
function isFunctionKey(key: string): boolean {
  return /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
}

/**
 * Mirrors `settings::shortcut_problem`: a key without Ctrl, Alt or Meta would be taken from every
 * terminal and text field.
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

export function matchShortcut(
  e: KeyLike,
  bindings: Bindings = shortcutStore.getState().bindings,
  mac: boolean = IS_MAC,
): ShortcutAction | null {
  return matchIn(GLOBAL_ACTIONS, e, bindings, mac);
}

export function matchDocumentShortcut(
  e: KeyLike,
  bindings: Bindings = shortcutStore.getState().bindings,
  mac: boolean = IS_MAC,
): DocumentAction | null {
  return matchIn(DOCUMENT_ONLY, e, bindings, mac);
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
    // "+" usually needs Shift: the default Ctrl+= also answers to Ctrl++.
    const plus = PLUS_ACTIONS.has(id) ? plusAlias(keys) : undefined;
    if (plus && keys === defaultShortcuts(mac)[id] && matches(e, parseKeys(plus)!, mac)) return id;
  }
  return null;
}

/**
 * 0-based. The typed character must be the digit, so AltGr combinations ("@" on Nordic layouts) are
 * not taken; on macOS with Option the physical digit key counts.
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

/** In macOS's order. */
const MAC_MODIFIERS: readonly [string, string][] = [
  ["Ctrl", "⌃"],
  ["Alt", "⌥"],
  ["Shift", "⇧"],
  ["Meta", "⌘"],
];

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

/** `modifiersOnly`: `keys` are modifiers alone (`selectProject`). */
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

const ARIA_MODIFIERS: Readonly<Record<string, string>> = {
  Ctrl: "Control",
  Cmd: "Meta",
  Meta: "Meta",
  Alt: "Alt",
  Shift: "Shift",
};
const ARIA_KEY =
  /^(?:F\d{1,2}|Arrow(?:Left|Right|Up|Down)|Enter|Tab|Backspace|Delete|Escape|Space|Page(?:Up|Down)|Home|End|\S)$/u;

/** For `aria-keyshortcuts`, of keys as they are shown ([displayKeys]); undefined for a text that names no keys. */
export function ariaKeys(shown: string | undefined): string | undefined {
  if (!shown) return undefined;
  const mods: string[] = [];
  let rest = shown;
  for (const [name, symbol] of MAC_MODIFIERS)
    if (rest.startsWith(symbol)) {
      mods.push(ARIA_MODIFIERS[name]!);
      rest = rest.slice(symbol.length);
    }
  for (let at = rest.indexOf("+"); at > 0; at = rest.indexOf("+")) {
    const mod = ARIA_MODIFIERS[rest.slice(0, at)];
    if (mod === undefined) return undefined;
    mods.push(mod);
    rest = rest.slice(at + 1);
  }
  const named = Object.entries(MAC_KEYS).find(([, symbol]) => symbol === rest)?.[0] ?? rest;
  if (!ARIA_KEY.test(named)) return undefined;
  return [...mods, named === "+" ? "Plus" : named].join("+");
}

/**
 * Keys that are not configurable. Texts name only these or a default of the table; a test checks
 * it.
 */
export const FIXED_KEYS: readonly string[] = [
  "Mod+C",
  "Mod+X",
  "Mod+V",
  "Mod+A",
  "Mod+F",
  "Mod+G",
  "Mod+Z",
  "Mod+Enter",
  "Mod+click",
  "Mod+Alt+B",
  "Mod+Alt+[",
  "Mod+Alt+]",
  "Mod+Shift+[",
  "Mod+Shift+]",
  "Mod+Shift+C",
  "Mod+Shift+V",
  "Mod+Shift+F",
  "Mod+Shift+Left",
];

/** `Mod` is Cmd on macOS and Ctrl elsewhere. */
export const keyText = (text: string, mac: boolean = IS_MAC): string =>
  text.replace(/\bMod\b/g, mac ? "Cmd" : "Ctrl");

export const keyTextFor = (linux: string, macText: string, mac: boolean = IS_MAC): string =>
  keyText(mac ? macText : linux, mac);

/** `index` is 0-based; null past the ninth or when it is off. */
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
 * Null for a modifier alone. On macOS with Option the physical key is recorded: Option+S types "ß",
 * Option+E is a dead key.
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

function physicalKey(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter) return letter;
  const digit = /^Digit([0-9])$/.exec(code)?.[1];
  if (digit) return digit;
  return Object.entries(CODE_OF).find(([, c]) => c === code)?.[0];
}

export function modifiersOf(e: KeyLike): string | null {
  const mods = [e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt", e.metaKey && "Meta"];
  const text = mods.filter(Boolean).join("+");
  return text === "" ? null : text;
}
