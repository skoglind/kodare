// The backend marks `<html data-platform>` before the first paint; `navigator.platform` covers a
// page without the mark.

function detectMac(mark: string | undefined, navigatorPlatform: string | undefined): boolean {
  return mark === "mac" || /^Mac/i.test(navigatorPlatform ?? "");
}

/** Typed here: the module is also loaded where there is no page (a Node test). */
const page = globalThis as {
  document?: { documentElement?: { dataset?: Record<string, string | undefined> } };
  navigator?: { platform?: string };
};

/** Cmd is the command key, Option types characters, Ctrl reaches the terminal. */
export const IS_MAC: boolean = detectMac(
  page.document?.documentElement?.dataset?.platform,
  page.navigator?.platform,
);

/** WebView2's `navigator.platform` is "Win32". */
function detectWindows(mark: string | undefined, navigatorPlatform: string | undefined): boolean {
  return mark === "windows" || /^Win/i.test(navigatorPlatform ?? "");
}

/**
 * WebView2 serves custom protocols as http origins of their own (`http://kodare-page.localhost`).
 * The shortcuts stay Linux's.
 */
export const IS_WINDOWS: boolean = detectWindows(
  page.document?.documentElement?.dataset?.platform,
  page.navigator?.platform,
);

/** The sealed page for diagrams: `page.rs` serves it with a policy that lets it load and send nothing. */
export const diagramsUrl = (windows: boolean = IS_WINDOWS): string =>
  `${windows ? "http://kodare-page.localhost" : "kodare-page://localhost"}/diagrams/frame`;

export const IS_LINUX: boolean = !IS_MAC && !IS_WINDOWS;

interface Modifiers {
  ctrlKey: boolean;
  metaKey: boolean;
}

/** Ctrl on Linux and Windows, Cmd (Meta) on macOS. Callers check the other modifiers themselves. */
export const commandKey = (e: Modifiers, mac: boolean = IS_MAC): boolean =>
  mac ? e.metaKey : e.ctrlKey;

export const otherModifier = (e: Modifiers, mac: boolean = IS_MAC): boolean =>
  mac ? e.ctrlKey : e.metaKey;
