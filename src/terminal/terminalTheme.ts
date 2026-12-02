// xterm colours from the app's theme tokens (src/styles/theme.css), so the terminal matches the rest of Kodare.
// xterm needs concrete values, so the computed tokens are read at runtime; theme.css stays the only source
// (T-THEME-a, TH-01). T-THEME-d (TH-04, UX-08): the full palette — background, foreground, cursor, selection and the
// 16 ANSI colours (`--ansi-*`, each ≥ 4.5:1 on the background, tests/theme-contrast.test.ts) — read again for the
// theme `<html data-theme>` shows now; open terminals get it on every switch (TerminalPane).
import type { ITheme } from "@xterm/xterm";
import type { Theme } from "../ipc/types";

/** The computed value of `--name` on :root; undefined when unset (tests), so xterm keeps its own default. */
function token(name: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || undefined;
}

/** xterm's name of each ANSI colour; the token is `--ansi-` + the name in kebab case. */
export const ANSI_KEYS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const satisfies readonly (keyof ITheme)[];

const tokenOf = (key: string) => `--ansi-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

export function terminalTheme(): ITheme {
  const theme: ITheme = {
    background: token("--panel-2"),
    foreground: token("--text"),
    cursor: token("--accent"),
    cursorAccent: token("--panel-2"),
    selectionBackground: token("--terminal-selection"),
  };
  for (const key of ANSI_KEYS) theme[key] = token(tokenOf(key));
  return theme;
}

/** The lowest contrast xterm lets text have (T-THEME-d, TH-04): in light, 4.5 as a safety net for programs that
 * assume a dark background (256-colour and true-colour text, which the palette does not reach); in dark, xterm's
 * default (no adjustment). */
export function minimumContrast(theme: Theme): number {
  return theme === "light" ? 4.5 : 1;
}
