// T-M1-06 — shortcut matcher (AC-M1-02, -05, -06, -08, -11).
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SHORTCUTS,
  keysOf,
  matchShortcut,
  modifiersOf,
  parseKeys,
  projectSlot,
  projectSlotLabel,
  setShortcutOverrides,
  shortcutLabel,
  shortcutStore,
  type KeyLike,
} from "./shortcuts";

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
    expect(matchShortcut(key("=", { ctrlKey: true, altKey: true }))).toBeNull();
    expect(matchShortcut(key("-"))).toBeNull();
    expect(matchShortcut(key("0"))).toBeNull();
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
