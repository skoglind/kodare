// The light or dark theme of this window (T-THEME-c, TH-02, D-198). The backend resolves `appearance.theme` (and, for
// `system`, the desktop's preference) and builds each window with an initialization script that sets
// `<html data-theme>` before the first paint; this module asks for the theme once the page runs (a reload after a
// switch starts from the theme the window was built with) and follows every change. The palettes are CSS only
// (src/styles/theme.css); `themeStore` is for code that draws with concrete colours (stage d: xterm, Mermaid,
// CodeMirror).
//
// The rest of the look comes the same way (T-INV-73, SET-08, DOC-06, UX-15): the backend's push carries the zoom
// (which the backend itself applies as every webview's zoom) and the terminal's and editor's fonts. The fonts become
// CSS variables on `<html>` (`--font-terminal`, `--font-editor`, `--font-editor-size`) and `lookStore`, so any
// window that calls `followAppearance` — the main window, the Inbox, any later one — has them.
import { createStore } from "zustand/vanilla";
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { Look, Theme } from "../ipc/types";
import { IS_MAC, IS_WINDOWS } from "./platform";

/** The look besides the theme. */
export type LookSettings = Omit<Look, "theme">;

/**
 * Kodare's monospace font (`--font-mono` in theme.css): what an empty font family means. macOS (TASK-000122): the
 * system's monospace font first, WKWebView's `monospace` being Courier. Windows (TASK-000132): Cascadia Mono, else
 * Consolas.
 */
export const monoFont = (mac: boolean, windows = false): string =>
  mac
    ? "ui-monospace, Menlo, monospace"
    : windows
      ? '"Cascadia Mono", Consolas, monospace'
      : "monospace";
export const MONO_FONT = monoFont(IS_MAC, IS_WINDOWS);
/** The default text size of the terminals and the editor, in pixels. */
export const DEFAULT_FONT_SIZE = 13;
/** `appearance.zoom`'s bounds and default, percent (the Rust settings model has the same). */
export const ZOOM_MIN = 50;
export const ZOOM_MAX = 300;
export const ZOOM_DEFAULT = 100;
/** The zoom keys' steps, as browsers have them. */
export const ZOOM_STEPS: readonly number[] = [
  50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300,
];

export const DEFAULT_LOOK: LookSettings = {
  zoom: ZOOM_DEFAULT,
  terminal: { fontFamily: "", cursorStyle: "block", cursorBlink: true },
  editor: { fontFamily: "", fontSize: DEFAULT_FONT_SIZE },
};

/** The theme `<html>` carries: light only when it says so (the CSS default is dark). */
export function themeOf(
  root: HTMLElement | undefined = globalThis.document?.documentElement,
): Theme {
  return root?.dataset.theme === "light" ? "light" : "dark";
}

/** The window's theme now. */
export const themeStore = createStore<{ theme: Theme }>(() => ({ theme: themeOf() }));

/** The window's zoom and fonts now (T-INV-73). */
export const lookStore = createStore<{ look: LookSettings }>(() => ({ look: DEFAULT_LOOK }));

/** Shows `theme` (anything but "light" / "dark" is ignored). */
export function applyTheme(
  theme: Theme,
  root: HTMLElement = document.documentElement,
  store = themeStore,
): void {
  if (theme !== "light" && theme !== "dark") return;
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
  if (store.getState().theme !== theme) store.setState({ theme });
}

/** The font family a setting means: its own, or Kodare's monospace font when empty. */
export const fontFamilyOf = (family: string): string => (family.trim() === "" ? MONO_FONT : family);

/** Sets CSS variable `name` on `root`, or removes it so the stylesheet's fallback applies. */
function setVariable(root: HTMLElement, name: string, value: string | null): void {
  if (value === null) root.style.removeProperty(name);
  else if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
}

/** Shows `look`: the theme, the fonts as CSS variables, the rest in `looks`. A payload that is not a look is ignored. */
export function applyLook(
  look: Look,
  root: HTMLElement = document.documentElement,
  themes = themeStore,
  looks = lookStore,
): void {
  if (typeof look !== "object" || look === null) return;
  applyTheme(look.theme, root, themes);
  const settings: LookSettings = {
    zoom: typeof look.zoom === "number" ? look.zoom : ZOOM_DEFAULT,
    terminal: { ...DEFAULT_LOOK.terminal, ...look.terminal },
    editor: { ...DEFAULT_LOOK.editor, ...look.editor },
  };
  const { terminal, editor } = settings;
  setVariable(root, "--font-terminal", terminal.fontFamily.trim() ? terminal.fontFamily : null);
  setVariable(root, "--font-editor", editor.fontFamily.trim() ? editor.fontFamily : null);
  setVariable(
    root,
    "--font-editor-size",
    editor.fontSize === DEFAULT_FONT_SIZE ? null : `${editor.fontSize}px`,
  );
  // The zoom, readable from outside (E2E): the backend has set the webview's zoom already.
  root.dataset.zoom = String(settings.zoom);
  if (JSON.stringify(looks.getState().look) !== JSON.stringify(settings))
    looks.setState({ look: settings });
}

/** Asks the backend for the look and follows its changes. A failure keeps the theme the window was built with. */
export async function followAppearance(
  ipc: Pick<Ipc, "appearanceListen">,
  root: HTMLElement = document.documentElement,
  store = themeStore,
  looks = lookStore,
): Promise<void> {
  // The theme the window was built with, before the backend's answer: readable from outside (E2E, T-THEME-e: no
  // flash at start means it is already the configured theme here).
  root.dataset.themeAtStart = themeOf(root);
  // A change can arrive over the channel before the answer: then the answer is older and is not applied.
  let changed = false;
  try {
    const now = await ipc.appearanceListen((look) => {
      changed = true;
      applyLook(look, root, store, looks);
    });
    if (!changed) applyLook(now, root, store, looks);
  } catch {
    // The page keeps the theme of its initialization script (dark without one).
  }
}

/** The zoom after a zoom key (T-INV-73): the next step up (1) or down (-1), or 100 % (0); within the bounds. */
export function nextZoom(current: number, step: -1 | 0 | 1): number {
  if (step === 0) return ZOOM_DEFAULT;
  if (step > 0) return ZOOM_STEPS.find((z) => z > current) ?? ZOOM_MAX;
  return [...ZOOM_STEPS].reverse().find((z) => z < current) ?? ZOOM_MIN;
}

/**
 * The zoom keys (T-INV-73): each press writes `appearance.zoom` (the backend then zooms every window). Writes run one
 * at a time; presses faster than the writes step on from the value last asked for, not the one last saved.
 */
export function createZoomControl(deps: {
  /** `appearance.zoom` as last read. */
  current(): number;
  write(zoom: number): Promise<void>;
  notify(text: string): void;
}) {
  let target: number | null = null;
  let queue: Promise<void> = Promise.resolve();
  return {
    adjust(step: -1 | 0 | 1): Promise<void> {
      const from = target ?? deps.current();
      const next = nextZoom(from, step);
      if (next === from) return queue;
      target = next;
      queue = queue
        .then(() => deps.write(next))
        .catch((e: unknown) => deps.notify(`Could not change the zoom: ${toIpcError(e).message}`))
        .finally(() => {
          if (target === next) target = null;
        });
      return queue;
    },
  };
}
