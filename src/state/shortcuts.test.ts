import { describe, expect, it } from "vitest";
import {
  LINUX_SHORTCUTS,
  MAC_SHORTCUTS,
  matchDocumentShortcut,
  matchShortcut,
  shortcutProblem,
  SHORTCUT_IDS,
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

describe("matchShortcut", () => {
  const ctrl = (k: string, mods: Partial<KeyLike> = {}) => key(k, { ctrlKey: true, ...mods });
  it.each([
    // Another alphabet: the physical key counts.
    ["Ctrl+т on the N key", ctrl("т", { code: "KeyN" }), "newDocument"],
    ["Ctrl+з on the P key", ctrl("з", { code: "KeyP" }), "quickOpen"],
    // Dvorak and Colemak: the physical N and P keys type "b", "k" and "l", which stay with the shell.
    ["Ctrl+B on the N key", ctrl("b", { code: "KeyN" }), null],
    ["Ctrl+K on the N key", ctrl("k", { code: "KeyN" }), null],
    ["Ctrl+L on the P key", ctrl("l", { code: "KeyP" }), null],
    // Undo in many shells and editors.
    ["Ctrl+_", ctrl("_", { shiftKey: true }), null],
    // AltGr types another character.
    ["Ctrl+Alt+}", ctrl("}", { altKey: true }), null],
  ] as const)("matchShortcut: %s -> %s", (_name, event, action) => {
    expect(matchShortcut(event)).toBe(action);
  });
});

describe("macOS", () => {
  it("each table binds every action once, with keys a shortcut may have", () => {
    for (const table of [LINUX_SHORTCUTS, MAC_SHORTCUTS]) {
      expect(Object.keys(table)).toEqual(SHORTCUT_IDS);
      const used = SHORTCUT_IDS.filter((id) => id !== "selectProject" && table[id] !== "").map(
        (id) => table[id],
      );
      expect(new Set(used).size).toBe(used.length);
      for (const keys of used) expect(shortcutProblem(keys), keys).toBeNull();
    }
    for (const id of SHORTCUT_IDS)
      expect(MAC_SHORTCUTS[id] === "", id).toBe(LINUX_SHORTCUTS[id] === "");
  });
});

describe("AltGr on Windows", () => {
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
