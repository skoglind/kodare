// T-M1-06 — shortcut matcher (AC-M1-02, -05, -06, -08, -11).
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SHORTCUTS,
  displayKeys,
  isFunctionKey,
  LINUX_SHORTCUTS,
  MAC_SHORTCUTS,
  matchDocumentShortcut,
  keysOf,
  matchShortcut,
  modifiersOf,
  parseKeys,
  projectSlot,
  projectSlotLabel,
  setShortcutOverrides,
  shortcutLabel,
  shortcutProblem,
  shortcutStore,
  SHORTCUT_IDS,
  suggestedShortcuts,
  TERMINAL_KEEPS,
  terminalKeeps,
  type KeyLike,
} from "./shortcuts";
import { commandKey, detectMac, detectWindows, otherModifier } from "./platform";

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});
const cs = (k: string) => key(k, { ctrlKey: true, shiftKey: true });

describe("configurable shortcuts (D-108)", () => {
  it("overrides replace the default keys; an empty one turns the shortcut off", () => {
    const b = { ...DEFAULT_SHORTCUTS, toggleExplorer: "Ctrl+Alt+E", quickOpen: "" };
    expect(matchShortcut(key("e", { ctrlKey: true, altKey: true }), b)).toBe("toggleExplorer");
    expect(matchShortcut(cs("b"), b)).toBeNull();
    expect(matchShortcut(key("p", { ctrlKey: true }), b)).toBeNull();
    expect(matchShortcut(cs("d"), b)).toBe("toggleDocuments");
  });

  it("the project-tab modifiers can change", () => {
    const b = { ...DEFAULT_SHORTCUTS, selectProject: "Ctrl+Alt" };
    expect(projectSlot(key("3", { ctrlKey: true, altKey: true }), b)).toBe(2);
    expect(projectSlot(key("3", { altKey: true }), b)).toBeNull();
    expect(projectSlotLabel(0, b)).toBe("Ctrl+Alt+1");
    expect(projectSlotLabel(0, { ...b, selectProject: "" })).toBeNull();
    expect(shortcutLabel("selectProject", b)).toBe("Ctrl+Alt+1…9");
  });

  it("parses and records keys", () => {
    expect(parseKeys("Ctrl++")).toEqual({
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
      key: "+",
    });
    expect(parseKeys("Hyper+E")).toBeNull();
    expect(parseKeys("")).toBeNull();
    expect(keysOf(key("b", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+B");
    expect(keysOf(key("PageDown", { ctrlKey: true }))).toBe("Ctrl+PageDown");
    expect(keysOf(key(" ", { altKey: true }))).toBe("Alt+Space");
    expect(keysOf(key("Control", { ctrlKey: true }))).toBeNull();
    expect(modifiersOf(key("1", { ctrlKey: true, altKey: true }))).toBe("Ctrl+Alt");
    expect(modifiersOf(key("1"))).toBeNull();
  });

  it("a shortcut needs Ctrl, Alt or Meta unless it is F1–F24; Space combinations fire (SET-04)", () => {
    for (const bad of ["B", "Shift+B", "Space", "Shift+Space", "Enter", "F0", "F25"])
      expect(shortcutProblem(bad), bad).toMatch(/needs Ctrl, Alt or Meta/);
    for (const good of ["", "Ctrl+B", "Alt+Space", "Meta+K", "F11", "Shift+F5", "F24"])
      expect(shortcutProblem(good), good).toBeNull();
    expect(shortcutProblem("Hyper+E")).not.toBeNull();
    expect(isFunctionKey("F1")).toBe(true);
    expect(isFunctionKey("F01")).toBe(false);
    // keysOf writes the space bar as "Space"; the matcher takes the event's " " as that key.
    const bindings = { ...DEFAULT_SHORTCUTS, quickOpen: keysOf(key(" ", { ctrlKey: true }))! };
    expect(bindings.quickOpen).toBe("Ctrl+Space");
    expect(matchShortcut(key(" ", { ctrlKey: true }), bindings)).toBe("quickOpen");
    expect(matchShortcut(key(" "), bindings)).toBeNull();
  });

  it("the store takes the settings' overrides; unknown actions are ignored", () => {
    setShortcutOverrides({ openFolder: "Ctrl+O", launch: "Ctrl+L" });
    expect(shortcutStore.getState().bindings.openFolder).toBe("Ctrl+O");
    expect(matchShortcut(key("o", { ctrlKey: true }))).toBe("openFolder");
    setShortcutOverrides({});
    expect(shortcutStore.getState().bindings).toEqual(DEFAULT_SHORTCUTS);
  });
});

describe("projectSlot (D-104)", () => {
  it("Alt+1 … Alt+9 only, without other modifiers", () => {
    expect(projectSlot(key("1", { altKey: true }))).toBe(0);
    expect(projectSlot(key("9", { altKey: true }))).toBe(8);
    expect(projectSlot(key("0", { altKey: true }))).toBeNull();
    expect(projectSlot(key("1"))).toBeNull();
    expect(projectSlot(key("1", { altKey: true, ctrlKey: true }))).toBeNull();
    expect(projectSlot(key("1", { altKey: true, shiftKey: true }))).toBeNull();
    expect(projectSlot(key("@", { altKey: true, code: "Digit2" }))).toBeNull();
    expect(matchShortcut(key("1", { altKey: true }))).toBeNull();
  });

  it("labels the first nine tabs", () => {
    expect(projectSlotLabel(0)).toBe("Alt+1");
    expect(projectSlotLabel(8)).toBe("Alt+9");
    expect(projectSlotLabel(9)).toBeNull();
  });
});

describe("matchShortcut", () => {
  it("maps every documented binding", () => {
    expect(matchShortcut(cs("B"))).toBe("toggleExplorer");
    expect(matchShortcut(cs("D"))).toBe("toggleDocuments");
    expect(matchShortcut(cs("N"))).toBe("openFolder");
    expect(matchShortcut(cs("PageUp"))).toBe("previousProject");
    expect(matchShortcut(cs("PageDown"))).toBe("nextProject");
    expect(matchShortcut(cs("Enter"))).toBe("zoomTerminal");
    expect(matchShortcut(key("F11"))).toBe("toggleFullscreen");
  });

  it("letters match regardless of case", () => {
    expect(matchShortcut(cs("b"))).toBe("toggleExplorer");
  });

  it("requires exactly Ctrl+Shift (no Alt/Meta, not Ctrl or Shift alone)", () => {
    expect(matchShortcut(key("B", { ctrlKey: true }))).toBeNull();
    expect(matchShortcut(key("B", { shiftKey: true }))).toBeNull();
    expect(matchShortcut(key("B", { ctrlKey: true, shiftKey: true, altKey: true }))).toBeNull();
    expect(matchShortcut(key("B", { ctrlKey: true, shiftKey: true, metaKey: true }))).toBeNull();
    expect(matchShortcut(key("F11", { ctrlKey: true }))).toBeNull();
  });

  it("maps the terminal font keys; Shift is allowed for + only (AC-M2-21)", () => {
    const c = (k: string, shiftKey = false) => key(k, { ctrlKey: true, shiftKey });
    expect(matchShortcut(c("="))).toBe("fontBigger");
    expect(matchShortcut(c("+", true))).toBe("fontBigger");
    expect(matchShortcut(c("-"))).toBe("fontSmaller");
    expect(matchShortcut(c("0"))).toBe("fontReset");
    expect(matchShortcut(c("_", true))).toBeNull(); // Ctrl+_ is undo in many shells/editors
    // Ctrl+Alt is the window's zoom (T-INV-73), not the terminal font.
    expect(matchShortcut(key("=", { ctrlKey: true, altKey: true }))).toBe("zoomIn");
    expect(matchShortcut(key("-"))).toBeNull();
    expect(matchShortcut(key("0"))).toBeNull();
  });

  it("maps the zoom keys beside the terminal font keys (T-INV-73, UX-15, D-198)", () => {
    const c = (k: string, shiftKey = false) => key(k, { ctrlKey: true, altKey: true, shiftKey });
    expect(matchShortcut(c("="))).toBe("zoomIn");
    expect(matchShortcut(c("+", true))).toBe("zoomIn");
    // A Nordic layout types "+" without Shift.
    expect(matchShortcut(c("+"))).toBe("zoomIn");
    expect(matchShortcut(c("-"))).toBe("zoomOut");
    expect(matchShortcut(c("0"))).toBe("zoomReset");
    // AltGr combinations type another character: never taken.
    expect(matchShortcut(c("}"))).toBeNull();
    // A changed binding drops the "+" form.
    const bindings = { ...DEFAULT_SHORTCUTS, zoomIn: "Ctrl+Alt+Z" };
    expect(matchShortcut(c("+", true), bindings)).toBeNull();
    expect(matchShortcut(c("z"), bindings)).toBe("zoomIn");
  });

  it("Ctrl+N opens a new document, also on a non-Latin layout (KeyN); Ctrl+Shift+N stays Open folder (D-037)", () => {
    expect(matchShortcut(key("n", { ctrlKey: true }))).toBe("newDocument");
    expect(matchShortcut(key("т", { ctrlKey: true, code: "KeyN" }))).toBe("newDocument");
    expect(matchShortcut(key("N", { ctrlKey: true, shiftKey: true, code: "KeyN" }))).toBe(
      "openFolder",
    );
    expect(matchShortcut(key("n"))).toBeNull();
    expect(matchShortcut(key("n", { ctrlKey: true, altKey: true }))).toBeNull();
    // Dvorak / Colemak: the physical N key types "b" / "k" — those stay with the shell (F-T-M3-07-02).
    expect(matchShortcut(key("b", { ctrlKey: true, code: "KeyN" }))).toBeNull();
    expect(matchShortcut(key("k", { ctrlKey: true, code: "KeyN" }))).toBeNull();
  });

  it("ignores unbound keys", () => {
    expect(matchShortcut(cs("X"))).toBeNull();
    expect(matchShortcut(key("b"))).toBeNull();
  });
});

describe("keyboard defaults (T-INV-56)", () => {
  it("F6 / Shift+F6 cycle the panels; the one-panel focus keys are off by default (UX-01, D-198)", () => {
    expect(matchShortcut(key("F6"))).toBe("nextPanel");
    expect(matchShortcut(key("F6", { shiftKey: true }))).toBe("previousPanel");
    expect(matchShortcut(key("F6", { ctrlKey: true }))).toBeNull();
    for (const id of ["focusExplorer", "focusPersonal", "focusDocuments"] as const)
      expect(DEFAULT_SHORTCUTS[id], id).toBe("");
    expect(shortcutProblem(DEFAULT_SHORTCUTS.previousPanel)).toBeNull();
  });

  it("Ctrl+N is left to a focused terminal, Ctrl+P is not (DEC-000015 ctrl_pn)", () => {
    expect([...TERMINAL_KEEPS]).toEqual(["newDocument"]);
    expect(TERMINAL_KEEPS.has("quickOpen")).toBe(false);
  });
});

describe("macOS (TASK-000122)", () => {
  const cmd = (k: string, mods: Partial<KeyLike> = {}) => key(k, { metaKey: true, ...mods });

  it("the platform is known at start: the page's mark or navigator.platform; the tests run as Linux", () => {
    expect(detectMac("mac", "")).toBe(true);
    expect(detectMac(undefined, "MacIntel")).toBe(true);
    expect(detectMac(undefined, "Linux aarch64")).toBe(false);
    expect(detectMac(undefined, undefined)).toBe(false);
    // Windows (TASK-000132): WebView2's navigator.platform is "Win32"; its shortcuts are Linux's.
    expect(detectWindows("windows", "")).toBe(true);
    expect(detectWindows(undefined, "Win32")).toBe(true);
    expect(detectWindows(undefined, "Linux x86_64")).toBe(false);
    expect(detectWindows("mac", "MacIntel")).toBe(false);
    expect(DEFAULT_SHORTCUTS).toBe(LINUX_SHORTCUTS);
    expect(commandKey({ ctrlKey: true, metaKey: false }, false)).toBe(true);
    expect(commandKey({ ctrlKey: true, metaKey: false }, true)).toBe(false);
    expect(commandKey({ ctrlKey: false, metaKey: true }, true)).toBe(true);
    expect(otherModifier({ ctrlKey: true, metaKey: false }, true)).toBe(true);
  });

  it("each table binds every action once, with keys a shortcut may have", () => {
    for (const table of [LINUX_SHORTCUTS, MAC_SHORTCUTS]) {
      expect(Object.keys(table)).toEqual(SHORTCUT_IDS);
      const used = SHORTCUT_IDS.filter((id) => id !== "selectProject" && table[id] !== "").map(
        (id) => table[id],
      );
      expect(new Set(used).size).toBe(used.length);
      for (const keys of used) expect(shortcutProblem(keys), keys).toBeNull();
    }
    // The ones off by default are off on both.
    for (const id of SHORTCUT_IDS)
      expect(MAC_SHORTCUTS[id] === "", id).toBe(LINUX_SHORTCUTS[id] === "");
  });

  it("macOS's table uses Cmd where Linux uses Ctrl, and its own keys where macOS has its own", () => {
    const b = MAC_SHORTCUTS;
    expect(matchShortcut(cmd("n"), b, true)).toBe("newDocument");
    expect(matchShortcut(cmd("p"), b, true)).toBe("quickOpen");
    expect(matchShortcut(cmd("n", { shiftKey: true }), b, true)).toBe("openFolder");
    expect(matchShortcut(cmd(","), b, true)).toBe("openSettings");
    expect(matchShortcut(key("f", { metaKey: true, ctrlKey: true }), b, true)).toBe(
      "toggleFullscreen",
    );
    expect(matchShortcut(cmd("f", { shiftKey: true }), b, true)).toBe("searchInFiles");
    expect(matchShortcut(cmd("ArrowRight", { altKey: true }), b, true)).toBe("nextProject");
    // Cmd++ (Shift for "+") is the terminal font's too, and Ctrl+Cmd+= the window's zoom.
    expect(matchShortcut(cmd("+", { shiftKey: true }), b, true)).toBe("fontBigger");
    expect(matchShortcut(key("=", { metaKey: true, ctrlKey: true }), b, true)).toBe("zoomIn");
    // Ctrl alone is the terminal's on macOS.
    expect(matchShortcut(key("n", { ctrlKey: true }), b, true)).toBeNull();
    expect(matchDocumentShortcut(cmd("w"), b, true)).toBe("closeDocument");
    expect(matchDocumentShortcut(cmd("ß", { altKey: true, code: "KeyS" }), b, true)).toBe(
      "saveAllDocuments",
    );
    expect(matchDocumentShortcut(key("Tab", { ctrlKey: true }), b, true)).toBe("nextDocument");
    expect(suggestedShortcuts(true).decisionInbox).toBe("Meta+Alt+I");
    expect([...terminalKeeps(true)]).toEqual([]);
  });

  it("Cmd+1 … 9 select the project tabs; with Option the physical digit counts", () => {
    expect(projectSlot(cmd("3"), MAC_SHORTCUTS, true)).toBe(2);
    expect(projectSlot(key("3", { altKey: true }), MAC_SHORTCUTS, true)).toBeNull();
    const option = { ...MAC_SHORTCUTS, selectProject: "Meta+Alt" };
    expect(projectSlot(cmd("£", { altKey: true, code: "Digit3" }), option, true)).toBe(2);
    // Not on Linux: there the typed character must be the digit (AltGr).
    expect(
      projectSlot(key("£", { altKey: true, code: "Digit3" }), LINUX_SHORTCUTS, false),
    ).toBeNull();
    const zoom = { ...MAC_SHORTCUTS, zoomIn: "Meta+Alt+=" };
    expect(matchShortcut(cmd("≠", { altKey: true, code: "Equal" }), zoom, true)).toBe("zoomIn");
  });

  it("macOS shows the keys with its symbols, in its order; Linux as written", () => {
    expect(displayKeys("Meta+Shift+N", true)).toBe("⇧⌘N");
    expect(displayKeys("Ctrl+Meta+F", true)).toBe("⌃⌘F");
    expect(displayKeys("Meta+Alt+ArrowLeft", true)).toBe("⌥⌘←");
    expect(displayKeys("Meta++", true)).toBe("⌘+");
    expect(displayKeys("Shift+F6", true)).toBe("⇧F6");
    expect(displayKeys("", true)).toBe("");
    expect(displayKeys("Ctrl+Shift+B", false)).toBe("Ctrl+Shift+B");
    expect(shortcutLabel("selectProject", MAC_SHORTCUTS, true)).toBe("⌘1…9");
    expect(projectSlotLabel(1, MAC_SHORTCUTS, true)).toBe("⌘2");
    expect(shortcutLabel("openFolder", MAC_SHORTCUTS, true)).toBe("⇧⌘N");
    expect(shortcutLabel("selectProject", LINUX_SHORTCUTS, false)).toBe("Alt+1…9");
  });

  it("records an Option combination by its physical key on macOS", () => {
    expect(keysOf(cmd("ß", { altKey: true, code: "KeyS" }), true)).toBe("Alt+Meta+S");
    expect(keysOf(cmd("Dead", { altKey: true, code: "KeyE" }), true)).toBe("Alt+Meta+E");
    expect(keysOf(cmd("¡", { altKey: true, code: "Digit1" }), true)).toBe("Alt+Meta+1");
    expect(keysOf(key("ß", { altKey: true, code: "KeyS" }), false)).toBe("Alt+ß");
    expect(keysOf(key("Dead", { altKey: true, code: "KeyE" }), false)).toBeNull();
  });
});

describe("AltGr on Windows (TASK-000132)", () => {
  const altGr = (k: string, code: string) => ({
    key: k,
    code,
    ctrlKey: true,
    altKey: true,
    shiftKey: false,
    metaKey: false,
    getModifierState: (m: string) => m === "AltGraph",
  });
  it("a character typed with AltGr (Ctrl+Alt there) is text, not a Ctrl+Alt shortcut", () => {
    expect(matchDocumentShortcut(altGr("ś", "KeyS"), LINUX_SHORTCUTS, false)).toBeNull();
    expect(matchShortcut(altGr("}", "Digit0"), LINUX_SHORTCUTS, false)).toBeNull();
    // The left Ctrl and Alt keys (no AltGraph) still reach the shortcut.
    expect(
      matchDocumentShortcut(
        { ...altGr("s", "KeyS"), getModifierState: () => false },
        LINUX_SHORTCUTS,
        false,
      ),
    ).toBe("saveDocumentAs");
  });
});
