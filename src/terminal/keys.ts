// Keys the terminal takes from the shell; everything else reaches it. The app's own shortcuts are stopped earlier, in
// the capture phase (src/state/shortcuts.ts).
import type { AgentId, Foreground } from "../ipc/types";
import { IS_MAC } from "../state/platform";
import type { KeyLike } from "../state/shortcuts";

type TerminalKeyAction = "copy" | "paste" | "contextPaste" | "find";

/**
 * Ctrl+C copies only while text is selected, else it interrupts. Ctrl+F stays the shell's (readline's
 * forward-char). The physical key (`code`) counts when the layout's character is not Latin (Cyrillic "с").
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
 * macOS: every Ctrl key reaches the program. Cmd+C and Cmd+V are the app's Edit menu's: its Paste arrives as a
 * paste event, which the pane sanitizes.
 */
function macTerminalKeyAction(e: KeyLike & { code?: string }): TerminalKeyAction | null {
  if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  const key = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : (e.code ?? "");
  return key === "f" || key === "KeyF" ? "find" : null;
}

type CtrlVOutcome = "paste" | "send";

/** The byte a terminal sends for Ctrl+V (SYN). */
export const CTRL_V = "\x16";

/** What an agent's prompt takes that a plain terminal does not send. */
export interface PromptKeys {
  /** For Shift+Enter: a new line. xterm.js would send a plain CR, which submits. */
  newline: string;
  /** For a paste without text: the agent takes the picture from the clipboard itself. Left out: not known to. */
  picture?: string;
}

/** `newline` is the backend's too: `src-tauri/crates/kodare-terminals/src/agent/`. */
const PROMPT_KEYS: Partial<Record<AgentId, PromptKeys>> = {
  // ESC CR is what its `/terminal-setup` configures.
  claude: { newline: "\x1b\r", picture: CTRL_V },
  copilot: { newline: "\n" },
  antigravity: { newline: "\n", picture: CTRL_V },
};

/** Of the terminal's agent while it runs; null: every key is a plain terminal's. */
export const promptKeys = (agent: AgentId, foreground: Foreground): PromptKeys | null =>
  (foreground === "claude" && PROMPT_KEYS[agent]) || null;

/**
 * What a plain Ctrl+V does. An agent with keys of its own: paste. Another program on the alternate screen (vim, less)
 * gets ^V. Otherwise paste. The agent is checked first: Claude Code draws on the normal screen, and a stale "claude"
 * only means a paste.
 */
export function ctrlVOutcome(agent: PromptKeys | null, alternateScreen: boolean): CtrlVOutcome {
  if (agent) return "paste";
  return alternateScreen ? "send" : "paste";
}

export const isShiftEnter = (e: KeyLike): boolean =>
  e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;

/** The first characters of a PNG, JPEG, GIF or WebP that was read as text: bytes above 0x7f are Latin-1 or replaced. */
const PICTURE =
  /^(?:[\x89\ufffd]PNG\r?\n\x1a|[\x80-\xff\ufffd]{2,4}[^]{0,6}(?:JFIF|Exif)\0|GIF8[79]a[^]{0,3}\0|RIFF[^]{4,8}WEBPVP8)/;

/** Some programs offer a picture's bytes as text too. */
export function isPictureData(text: string): boolean {
  return PICTURE.test(text);
}

/**
 * Removes control characters but tab, newline and carriage return: a pasted `ESC[201~` could end bracketed paste
 * early and the rest would run as typed commands. The same rule as VTE and kitty.
 */
export function sanitizePaste(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}
