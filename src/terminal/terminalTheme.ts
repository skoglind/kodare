// xterm's colours, read from the theme's tokens (src/styles/theme.css) at runtime: xterm needs concrete values.
import type { ITheme } from "@xterm/xterm";
import type { Theme } from "../ipc/types";
import { themeToken } from "./themeToken";

/** The token is `--ansi-` + the name in kebab case. */
const ANSI_KEYS = [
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
    background: themeToken("--panel-2"),
    foreground: themeToken("--text"),
    cursor: themeToken("--accent"),
    cursorAccent: themeToken("--panel-2"),
    selectionBackground: themeToken("--terminal-selection"),
  };
  for (const key of ANSI_KEYS) theme[key] = themeToken(tokenOf(key));
  return theme;
}

/**
 * In light, 4.5: programs that assume a dark background use colours the palette does not reach. In dark, xterm's
 * default (no adjustment).
 */
export function minimumContrast(theme: Theme): number {
  return theme === "light" ? 4.5 : 1;
}
