// Keys the terminal handles itself instead of sending them to the shell (REQ-TERM-05, REQ-TERM-08). Everything else
// — Ctrl+C without a selection, Ctrl+Z/D/R/L/N, Alt+key, arrows, F-keys — reaches the shell. The application's own
// shortcuts (src/ui/shortcuts.ts: Ctrl+P, F6, F11, …) are stopped before they reach the terminal, in the capture phase,
// except those in `TERMINAL_KEEPS` (Ctrl+N, DEC-000015).
import type { Foreground } from "../ipc/types";
import { IS_MAC } from "../ui/platform";
import type { KeyLike } from "../ui/shortcuts";

export type TerminalKeyAction = "copy" | "paste" | "contextPaste" | "find";

/**
 * Ctrl+Shift+C / Ctrl+Shift+V, and without Shift (source 14, F14-09; D-092): Ctrl+Shift+V pastes, Ctrl+V is the
 * contextual paste (`contextPaste`, J6: see [`ctrlVOutcome`]), Ctrl+C copies while text is selected (without a
 * selection it reaches the shell as the interrupt). Ctrl+Shift+F opens the find bar over the scrollback (T-INV-58);
 * Ctrl+F stays the shell's (readline's forward-char). The physical key (`code`) is used when the layout's character is
 * not Latin (e.g. Cyrillic "с"), so the shortcuts work on every layout (F-T-M2-05-06).
 */
export function terminalKeyAction(
  e: KeyLike & { code?: string },
  hasSelection = false,
  mac: boolean = IS_MAC,
): TerminalKeyAction | null {
  if (mac) return macTerminalKeyAction(e);
  if (!e.ctrlKey || e.altKey || e.metaKey) return null;
  const key = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : (e.code ?? "");
  switch (key) {
    case "c":
    case "KeyC":
      return e.shiftKey || hasSelection ? "copy" : null;
    case "v":
    case "KeyV":
      return e.shiftKey ? "paste" : "contextPaste";
    case "f":
    case "KeyF":
      return e.shiftKey ? "find" : null;
    default:
      return null;
  }
}

/**
 * macOS (TASK-000122): every Ctrl key reaches the program (Ctrl+C interrupts, Ctrl+V is ^V — Claude Code attaches an
 * image with it, as in Terminal.app), and Cmd never does. Cmd+C and Cmd+V are left to the app's Edit menu: its Copy
 * copies xterm's selection (xterm answers the copy event) and its Paste arrives as a paste event, which the pane
 * sanitizes like every native paste (`sanitizePaste`). Only Cmd+F, the find bar, is the pane's own.
 */
function macTerminalKeyAction(e: KeyLike & { code?: string }): TerminalKeyAction | null {
  if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  const key = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : (e.code ?? "");
  return key === "f" || key === "KeyF" ? "find" : null;
}

/** What a plain Ctrl+V does (J6, D-147). */
export type CtrlVOutcome = "paste" | "pasteOrSend" | "send";

/** Ctrl+V as a key: the byte a terminal sends for it (SYN, the shell's and vim's "literal next" / visual block). */
export const CTRL_V = "\x16";

/**
 * What a plain Ctrl+V does (REQ-TERM-05 as amended by J6, D-137, D-147), decided at the key press:
 * - Claude Code in the foreground (the backend's foreground check, through the status poller): `pasteOrSend` — the
 *   clipboard's text is pasted as before (bracketed paste when Claude Code asked for it); a clipboard without text
 *   (an image) sends Ctrl+V, so Claude Code attaches the image itself.
 * - Another program on the alternate screen (vim, less, htop: xterm's active buffer): `send` — the program gets ^V.
 * - Otherwise (a shell prompt, `cat`, a REPL on the normal screen): `paste` — bracketed when the program enabled it.
 * Claude Code is checked first: it draws on the normal screen, and a stale "claude" from the poller only means a
 * paste. Ctrl+Shift+V and the context menu's Paste always paste.
 */
export function ctrlVOutcome(foreground: Foreground, alternateScreen: boolean): CtrlVOutcome {
  if (foreground === "claude") return "pasteOrSend";
  return alternateScreen ? "send" : "paste";
}

/** What Shift+Enter sends while Claude Code runs in the foreground: ESC CR (Alt+Enter), which Claude Code reads as a
 * new line in its prompt — what its `/terminal-setup` configures in other terminals (D-065). xterm.js would send a
 * plain CR, which submits. */
export const CLAUDE_NEWLINE = "\x1b\r";

/** Shift+Enter alone (no Ctrl / Alt / Meta). */
export const isShiftEnter = (e: KeyLike): boolean =>
  e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;

/**
 * Text that is safe to paste into a terminal: control characters other than tab, newline and carriage return are
 * removed (C0, DEL and C1, which includes ESC and CSI). A pasted `ESC[201~` could otherwise end bracketed paste early
 * and the rest would run as typed commands (F-T-M2-05-01) — the same rule as VTE and kitty.
 */
export function sanitizePaste(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}
