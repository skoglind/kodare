// The platform the page runs on (TASK-000122, PLAT-13): macOS or not, known at start. The backend's initialization
// script marks `<html data-platform="mac">` on macOS before the first paint (src-tauri/src/appearance.rs, for the
// stylesheet's fonts); the WebView's `navigator.platform` ("MacIntel" in WKWebView, "Linux …" in WebKitGTK) says the
// same and covers a page without the mark. Everything that differs on macOS — the default shortcuts (Cmd instead of
// Ctrl), their labels (⌘), the terminal's copy and paste — asks `IS_MAC` or takes a `mac` argument for its tests.

/** Whether `mark` (`<html data-platform>`) or `navigatorPlatform` names macOS. */
export function detectMac(
  mark: string | undefined,
  navigatorPlatform: string | undefined,
): boolean {
  return mark === "mac" || /^Mac/i.test(navigatorPlatform ?? "");
}

/** What this module reads of the page (typed here: it is also loaded where there is none, e.g. a Node test). */
const page = globalThis as {
  document?: { documentElement?: { dataset?: Record<string, string | undefined> } };
  navigator?: { platform?: string };
};

/** macOS: Cmd is the command key, Option types characters, Ctrl reaches the terminal. */
export const IS_MAC: boolean = detectMac(
  page.document?.documentElement?.dataset?.platform,
  page.navigator?.platform,
);

/** Whether `mark` (`<html data-platform>`) or `navigatorPlatform` ("Win32" in WebView2) names Windows. */
export function detectWindows(
  mark: string | undefined,
  navigatorPlatform: string | undefined,
): boolean {
  return mark === "windows" || /^Win/i.test(navigatorPlatform ?? "");
}

/**
 * Windows (TASK-000132): WebView2 serves Kodare's custom protocols as http origins of their own
 * (`http://kodare-page.localhost`), and its fonts differ. The shortcuts stay Linux's (Ctrl).
 */
export const IS_WINDOWS: boolean = detectWindows(
  page.document?.documentElement?.dataset?.platform,
  page.navigator?.platform,
);

interface Modifiers {
  ctrlKey: boolean;
  metaKey: boolean;
}

/**
 * The command modifier of a key press: Ctrl on Linux (as every Ctrl shortcut before), Cmd (Meta) on macOS. Callers
 * keep their checks of the other modifiers; [`otherModifier`] is the one this is not.
 */
export const commandKey = (e: Modifiers, mac: boolean = IS_MAC): boolean =>
  mac ? e.metaKey : e.ctrlKey;

/** The other one of Ctrl and Cmd: Meta on Linux, Ctrl on macOS. */
export const otherModifier = (e: Modifiers, mac: boolean = IS_MAC): boolean =>
  mac ? e.ctrlKey : e.metaKey;
