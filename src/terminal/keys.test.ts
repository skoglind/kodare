// T-M2-05 — the terminal takes Ctrl+Shift+C/V, Ctrl+V and (with a selection) Ctrl+C from the shell (AC-M2-17, AC-M2-19,
// F14-09).
import { describe, expect, it } from "vitest";
import { matchShortcut, TERMINAL_KEEPS } from "../ui/shortcuts";
import {
  CLAUDE_NEWLINE,
  ctrlVOutcome,
  isShiftEnter,
  sanitizePaste,
  terminalKeyAction,
} from "./keys";

const key = (
  k: string,
  mods: Partial<{ ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }> = {},
) => ({
  key: k,
  ctrlKey: !!mods.ctrl,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
  metaKey: !!mods.meta,
});

describe("terminalKeyAction", () => {
  it("macOS (TASK-000122): Ctrl reaches the program, Cmd+C / Cmd+V are the Edit menu's, Cmd+F finds", () => {
    expect(terminalKeyAction(key("c", { ctrl: true }), true, true)).toBeNull();
    expect(terminalKeyAction(key("v", { ctrl: true }), false, true)).toBeNull();
    expect(terminalKeyAction(key("c", { ctrl: true, shift: true }), true, true)).toBeNull();
    expect(terminalKeyAction(key("c", { meta: true }), true, true)).toBeNull();
    expect(terminalKeyAction(key("v", { meta: true }), false, true)).toBeNull();
    expect(terminalKeyAction(key("f", { meta: true }), false, true)).toBe("find");
    expect(terminalKeyAction({ ...key("а", { meta: true }), code: "KeyF" }, false, true)).toBe(
      "find",
    );
    expect(terminalKeyAction(key("f", { ctrl: true, shift: true }), false, true)).toBeNull();
  });

  it("works on non-Latin layouts through the physical key (F-T-M2-05-06)", () => {
    const cyrillic = (k: string, code: string) => ({
      ...key(k, { ctrl: true, shift: true }),
      code,
    });
    expect(terminalKeyAction(cyrillic("С", "KeyC"))).toBe("copy");
    expect(terminalKeyAction(cyrillic("М", "KeyV"))).toBe("paste");
    // A Latin key decides by its character, whatever the physical key (e.g. Dvorak).
    expect(terminalKeyAction({ ...key("x", { ctrl: true, shift: true }), code: "KeyC" })).toBe(
      null,
    );
  });

  it("Ctrl+V is the contextual paste; Ctrl+C copies only with a selection, else it reaches the shell (F14-09, J6)", () => {
    expect(terminalKeyAction(key("v", { ctrl: true }))).toBe("contextPaste");
    expect(terminalKeyAction(key("c", { ctrl: true }))).toBeNull();
    expect(terminalKeyAction(key("c", { ctrl: true }), true)).toBe("copy");
    expect(terminalKeyAction(key("z", { ctrl: true }), true)).toBeNull();
  });

  it("copies and pastes with Ctrl+Shift+C / Ctrl+Shift+V (either case)", () => {
    expect(terminalKeyAction(key("C", { ctrl: true, shift: true }))).toBe("copy");
    expect(terminalKeyAction(key("v", { ctrl: true, shift: true }))).toBe("paste");
  });

  it("Ctrl+Shift+F opens the find bar; Ctrl+F stays the shell's forward-char (T-INV-58)", () => {
    expect(terminalKeyAction(key("F", { ctrl: true, shift: true }))).toBe("find");
    expect(terminalKeyAction({ ...key("А", { ctrl: true, shift: true }), code: "KeyF" })).toBe(
      "find",
    );
    expect(terminalKeyAction(key("f", { ctrl: true }))).toBeNull();
    expect(matchShortcut(key("F", { ctrl: true, shift: true }))).toBeNull();
  });

  it("leaves every key the shell needs to the shell and is not taken by the app either", () => {
    const shellKeys = [
      key("f", { ctrl: true }),
      key("c", { ctrl: true }),
      key("z", { ctrl: true }),
      key("d", { ctrl: true }),
      key("r", { ctrl: true }),
      key("l", { ctrl: true }),
      key("b", { alt: true }),
      key("f", { alt: true }),
      key("ArrowUp"),
      key("Home"),
      key("End"),
      key("PageUp"),
      key("PageDown"),
      ...["F1", "F2", "F3", "F4", "F5", "F7", "F8", "F9", "F10", "F12"].map((f) => key(f)),
      key("c", { ctrl: true, alt: true, shift: true }),
    ];
    for (const k of shellKeys) {
      expect(terminalKeyAction(k), JSON.stringify(k)).toBeNull();
      expect(matchShortcut(k), JSON.stringify(k)).toBeNull();
    }
  });

  it("F6 (panels, T-INV-56) and F11 are the only function keys the application takes", () => {
    expect(matchShortcut(key("F11"))).toBe("toggleFullscreen");
    expect(matchShortcut(key("F6"))).toBe("nextPanel");
    expect(matchShortcut(key("F6", { shift: true }))).toBe("previousPanel");
  });

  it("Ctrl+N is the shell's in a terminal: the app leaves it there (DEC-000015)", () => {
    expect(terminalKeyAction(key("n", { ctrl: true }))).toBeNull();
    expect(TERMINAL_KEEPS.has(matchShortcut(key("n", { ctrl: true }))!)).toBe(true);
  });
});

describe("ctrlVOutcome (J6, D-147)", () => {
  it("pastes at a shell or a normal-screen program, sends ^V on the alternate screen, keeps Claude Code's paste", () => {
    expect(ctrlVOutcome("shell", false)).toBe("paste");
    expect(ctrlVOutcome("other", false)).toBe("paste");
    expect(ctrlVOutcome("other", true)).toBe("send");
    expect(ctrlVOutcome("shell", true)).toBe("send"); // a stale "shell" while vim already draws
    expect(ctrlVOutcome("claude", false)).toBe("pasteOrSend");
    expect(ctrlVOutcome("claude", true)).toBe("pasteOrSend");
  });
});

describe("sanitizePaste (F-T-M2-05-01)", () => {
  it("removes control characters that could end bracketed paste or inject sequences", () => {
    const evil = "echo a\x1b[201~echo b\r";
    expect(sanitizePaste(evil)).toBe("echo a[201~echo b\r");
    expect(sanitizePaste("x\x9b201~y")).toBe("x201~y"); // C1 CSI
    expect(sanitizePaste("a\x00b\x07c\x7fd\x08e")).toBe("abcde");
  });

  it("keeps tabs, newlines, carriage returns and all printable text", () => {
    const text = 'for f in *; do\n\techo "$f" — åäö 日本 🙂\r\ndone';
    expect(sanitizePaste(text)).toBe(text);
  });
});

describe("Shift+Enter (D-065)", () => {
  it("is recognised alone and sends ESC CR, Claude Code's new line", () => {
    expect(isShiftEnter(key("Enter", { shift: true }))).toBe(true);
    expect(isShiftEnter(key("Enter"))).toBe(false);
    expect(isShiftEnter(key("Enter", { shift: true, ctrl: true }))).toBe(false);
    expect(isShiftEnter(key("Enter", { shift: true, alt: true }))).toBe(false);
    expect(CLAUDE_NEWLINE).toBe("\x1b\r");
  });
});
