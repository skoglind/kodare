// The backend's initialization script sets `<html data-theme>` before the first paint; after a
// reload that is the theme the window was built with, so the page asks again.
import { createStore } from "zustand/vanilla";
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { Accent, Look, Palette, Theme } from "../ipc/types";
import { IS_MAC, IS_WINDOWS } from "../state/platform";

/** The same lists as `--font-mono` in theme.css. WKWebView's `monospace` is Courier. */
const monoFont = (mac: boolean, windows = false): string =>
  mac
    ? "ui-monospace, Menlo, monospace"
    : windows
      ? '"Cascadia Mono", Consolas, monospace'
      : "monospace";
export const MONO_FONT = monoFont(IS_MAC, IS_WINDOWS);
/** Percent; the Rust settings model has the same bounds. */
export const ZOOM_MIN = 50;
export const ZOOM_MAX = 300;
export const ZOOM_DEFAULT = 100;
const ZOOM_STEPS: readonly number[] = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300];

function themeOf(root: HTMLElement | undefined = globalThis.document?.documentElement): Theme {
  return root?.dataset.theme === "light" ? "light" : "dark";
}

/**
 * `colours`: changes with every palette and accent. What reads computed colours (terminals,
 * diagrams, icons) reads them again when it does.
 */
export const themeStore = createStore<{ theme: Theme; colours: string }>(() => ({
  theme: themeOf(),
  colours: "",
}));

const PALETTES: readonly Palette[] = ["dark", "soft", "black", "light", "warm"];
const ACCENTS: readonly Accent[] = ["blue", "green", "violet", "orange", "pink", "grey"];

export function applyTheme(
  theme: Theme,
  root: HTMLElement = document.documentElement,
  store = themeStore,
): void {
  if (theme !== "light" && theme !== "dark") return;
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
  if (store.getState().theme !== theme) store.setState({ theme });
}

/** A payload that is not a look is ignored. */
function applyLook(
  look: Look,
  root: HTMLElement = document.documentElement,
  themes = themeStore,
): void {
  if (typeof look !== "object" || look === null) return;
  if (PALETTES.includes(look.palette)) root.dataset.palette = look.palette;
  if (ACCENTS.includes(look.accent)) root.dataset.accent = look.accent;
  // After the attributes: a listener reads the new colours.
  applyTheme(look.theme, root, themes);
  const colours = `${root.dataset.palette}/${root.dataset.accent}`;
  if (themes.getState().colours !== colours) themes.setState({ colours });
  // For E2E: the backend has set the webview's zoom already.
  root.dataset.zoom = String(typeof look.zoom === "number" ? look.zoom : ZOOM_DEFAULT);
}

export async function followAppearance(
  ipc: Pick<Ipc, "appearanceListen">,
  root: HTMLElement = document.documentElement,
  store = themeStore,
): Promise<void> {
  // A change that arrived before the answer is newer than it.
  let changed = false;
  try {
    const now = await ipc.appearanceListen((look) => {
      changed = true;
      applyLook(look, root, store);
    });
    if (!changed) applyLook(now, root, store);
  } catch {
    // The page keeps the theme of its initialization script.
  }
}

function nextZoom(current: number, step: -1 | 0 | 1): number {
  if (step === 0) return ZOOM_DEFAULT;
  if (step > 0) return ZOOM_STEPS.find((z) => z > current) ?? ZOOM_MAX;
  return [...ZOOM_STEPS].reverse().find((z) => z < current) ?? ZOOM_MIN;
}

/**
 * Writes run one at a time; faster presses step on from the value last asked for, not the one last
 * saved.
 */
export function createZoomControl(deps: {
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
