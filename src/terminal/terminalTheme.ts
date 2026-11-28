// xterm colours from the app's theme tokens (src/styles/theme.css), so the terminal matches the rest of Kodare.
import type { ITheme } from "@xterm/xterm";

/** Reads `--name` from :root, or `fallback` when unset (tests, or before styles load). */
function token(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

export function terminalTheme(): ITheme {
  return {
    background: token("--panel-2", "#0d151e"),
    foreground: token("--text", "#e8edf3"),
    cursor: token("--accent", "#4ea1ff"),
    cursorAccent: token("--panel-2", "#0d151e"),
    selectionBackground: "rgba(78, 161, 255, 0.35)",
  };
}
