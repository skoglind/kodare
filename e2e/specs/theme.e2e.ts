// T-THEME-e (TH-05): the light and the dark theme in both windows, switched live, and no flash at start.
//
// - The run starts dark: wdio.conf.ts pins `appearance.theme: "dark"` (the default, `system`, would follow the
//   machine's desktop). The tokens are checked against src/styles/theme.css, so a palette change needs no edit here.
// - Settings › Global › General › Appearance › Theme = Light: written to the global settings.json at once; the main
//   window switches live (`<html data-theme>`, the computed tokens, both terminals: the host's `data-theme` and the
//   colour it paints), and Claude Code's own theme follows (`claude.followTheme`, in the temporary HOME, T-THEME-d).
// - The Inbox window opens in the theme of the moment with no dark first, and both windows follow a switch written to
//   the settings file by hand (the global settings watch).
// - A restart with light set starts light: the theme was on `<html>` before the page's own scripts ran
//   (`data-theme-at-start`, the window's initialization script), so the first frame is never dark.
//
// `system` is not run here: whether the private bus reaches a desktop portal depends on the machine. The resolver is
// unit-tested (src-tauri/tests/appearance.rs) and the desktop following is on the manual checklist (Plasma, GNOME).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectSaved, LOCKED, pngPixel } from "../helpers";
import { E2E_APPLICATION, E2E_PROJECTS, E2E_ROOT, E2E_TMP } from "../paths";

type Theme = "dark" | "light";

const [ALPHA, BETA] = [E2E_PROJECTS[0]!, E2E_PROJECTS[1]!];
const B = "[aria-label='beta']";
const GLOBAL_SETTINGS = join(E2E_TMP, "config/kodare/settings.json");
const CLAUDE_SETTINGS = join(E2E_TMP, "home/.claude/settings.json");
const terminal = (role: "claude" | "personal") =>
  `${B} [data-terminal-role='${role}'] .terminal__xterm`;
const widget = () => $(`${B} section.widget[aria-labelledby$='-decisions-title']`);

/** A token of each palette, as src/styles/theme.css defines it (the light block falls back to the dark value). */
function palette(theme: Theme, token: string): string {
  const css = readFileSync(join(E2E_ROOT, "src/styles/theme.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  const block = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    if (at < 0) throw new Error(`theme.css has no ${selector} block`);
    return css.slice(at, css.indexOf("}", at));
  };
  const value = (text: string) =>
    new RegExp(`(?<![\\w-])${token}:\\s*([^;]+);`).exec(text)?.[1]?.trim().toLowerCase();
  const dark = value(block(":root"));
  const own = theme === "light" ? value(block(':root[data-theme="light"]')) : undefined;
  const found = own ?? dark;
  if (!found) throw new Error(`theme.css does not define ${token}`);
  return found;
}

const rgb = (hex: string): [number, number, number] => {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
};

/** What the current window shows: its theme, the theme it started with and the computed tokens. */
function shown(): Promise<{ theme?: string; atStart?: string; bg: string; panel2: string }> {
  return browser.execute(() => {
    const root = document.documentElement;
    const style = getComputedStyle(root);
    return {
      theme: root.dataset.theme,
      atStart: root.dataset.themeAtStart,
      bg: style.getPropertyValue("--bg").trim().toLowerCase(),
      panel2: style.getPropertyValue("--panel-2").trim().toLowerCase(),
    };
  });
}

/** Waits until the current window shows `theme`, then checks its tokens are that palette's. */
async function expectWindowTheme(theme: Theme, timeout = 3_000) {
  await browser.waitUntil(async () => (await shown()).theme === theme, {
    timeout,
    timeoutMsg: `the window did not switch to ${theme}`,
  });
  const now = await shown();
  expect(now.bg).toBe(palette(theme, "--bg"));
  expect(now.panel2).toBe(palette(theme, "--panel-2"));
}

/** Both terminals of beta show `theme`: their own mark and, where screenshots work, the colour they paint. */
async function expectTerminalsTheme(theme: Theme) {
  for (const role of ["claude", "personal"] as const) {
    const host = $(terminal(role));
    await host.waitForExist({ timeout: 10_000 });
    await expect(host).toHaveAttribute("data-theme", theme, { wait: 3_000 });
    if (LOCKED) continue;
    // Low in the middle: below the prompt, so the terminal's background (xterm's canvas, or the host's padding).
    const size = await host.getSize();
    const shot = await browser.takeElementScreenshot(await host.elementId);
    const [r, g, b] = await pngPixel(shot, Math.round(size.width / 2), Math.round(size.height - 6));
    const want = rgb(palette(theme, "--panel-2"));
    const off = Math.max(Math.abs(r - want[0]), Math.abs(g - want[1]), Math.abs(b - want[2]));
    if (off > 6)
      throw new Error(
        `the ${role} terminal paints rgb(${r}, ${g}, ${b}), not ${palette(theme, "--panel-2")} (${theme})`,
      );
  }
}

/** The global settings file with `appearance.theme` = `theme`, written as a person (or another program) would. */
function writeTheme(theme: Theme) {
  const settings = JSON.parse(readFileSync(GLOBAL_SETTINGS, "utf8")) as Record<string, unknown>;
  settings.appearance = { ...(settings.appearance as object), theme };
  writeFileSync(GLOBAL_SETTINGS, JSON.stringify(settings, null, 2));
}

const claudeTheme = () =>
  existsSync(CLAUDE_SETTINGS)
    ? (JSON.parse(readFileSync(CLAUDE_SETTINGS, "utf8")) as { theme?: string }).theme
    : undefined;

const handles: { main?: string; inbox?: string } = {};

describe("T-THEME-e: the light and the dark theme", () => {
  it("starts dark, as the E2E settings say: tokens and terminals", async () => {
    await expectWindowTheme("dark");
    expect((await shown()).atStart).toBe("dark");
    await expectTerminalsTheme("dark");
  });

  it("Settings › Global › Appearance › Theme = Light: saved at once, the window and its terminals switch live, Claude Code's theme follows", async () => {
    await $(B).$("[role='tablist'][aria-label='Right panel']").$("button=Settings").click();
    const view = $(`${B} .settings`);
    await view.waitForDisplayed({ timeout: 5_000 });
    await view.$("[role='tablist'][aria-label='Settings']").$("button=Global").click();
    const select = view.$("select[aria-label='Theme']");
    await select.waitForDisplayed({ timeout: 5_000 });
    expect(await select.getValue()).toBe("dark");
    await select.selectByVisibleText("Light");
    await expectSaved();
    const written = JSON.parse(readFileSync(GLOBAL_SETTINGS, "utf8"));
    expect(written.appearance.theme).toBe("light");
    // Only the key changed: the E2E's Claude Code settings are still there.
    expect(written.claude.autoStart).toBe(false);
    // "Within a second" (TH-02); a little more here for a loaded machine.
    await expectWindowTheme("light", 2_000);
    await expectTerminalsTheme("light");
    // Claude Code's theme (unset: dark) follows to light (T-THEME-d, DEC-000017 `claude_theme`).
    await browser.waitUntil(() => claudeTheme() === "light", {
      timeout: 5_000,
      timeoutMsg: `Claude Code's theme did not follow (${claudeTheme()})`,
    });
  });

  it("the Inbox window opens light with no dark first, and both windows follow a switch in the settings file", async () => {
    await $(`.tab__label[title='${BETA}']`).click();
    await $(B).$("button=Workspace").click();
    await widget().waitForDisplayed({ timeout: 10_000 });
    const init = widget().$("button=Initialize structure");
    if (await init.isExisting()) await init.click();
    await widget().$("button=Open Inbox window").waitForDisplayed({ timeout: 10_000 });
    handles.main = await browser.getWindowHandle();
    await widget().$("button=Open Inbox window").click();
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 2, {
      timeout: 10_000,
      timeoutMsg: "the Inbox window did not open",
    });
    handles.inbox = (await browser.getWindowHandles()).find((h) => h !== handles.main)!;
    await browser.switchToWindow(handles.inbox);
    await $(".inbox").waitForExist({ timeout: 10_000 });
    await expectWindowTheme("light");
    // Built light: its initialization script set the theme before the page's scripts ran.
    expect((await shown()).atStart).toBe("light");

    // Dark again, written to the file by hand: the global settings watch switches both windows.
    writeTheme("dark");
    await expectWindowTheme("dark");
    await browser.switchToWindow(handles.main);
    await expectWindowTheme("dark");
    await expectTerminalsTheme("dark");
    await browser.waitUntil(() => claudeTheme() === "dark", {
      timeout: 5_000,
      timeoutMsg: `Claude Code's theme did not follow back (${claudeTheme()})`,
    });

    // And light once more, live in the Inbox window too.
    writeTheme("light");
    await expectWindowTheme("light");
    await browser.switchToWindow(handles.inbox);
    await expectWindowTheme("light");
    await browser.switchToWindow(handles.main);
  });

  it("a restart with light set starts light: the theme is on <html> before the page runs (no flash)", async () => {
    // Light is in the settings file (the test before). Alpha and beta named, beta last and so shown.
    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [ALPHA, BETA] },
    } as WebdriverIO.Capabilities);
    // The main window (should the Inbox window come back too, it is not the one asked).
    await browser.waitUntil(
      async () => {
        for (const h of await browser.getWindowHandles()) {
          await browser.switchToWindow(h);
          if (await $(`.project${B}:not([hidden])`).isExisting()) return true;
        }
        return false;
      },
      { timeout: 15_000, timeoutMsg: "the main window did not show beta after the restart" },
    );
    const now = await shown();
    expect(now.atStart).toBe("light");
    expect(now.theme).toBe("light");
    await expectWindowTheme("light");
    await expectTerminalsTheme("light");
    // A restart is no theme change: Claude Code's setting is left as it is.
    expect(claudeTheme()).toBe("light");
  });

  it("Dark in Settings switches back, live", async () => {
    await $(B).$("[role='tablist'][aria-label='Right panel']").$("button=Settings").click();
    const view = $(`${B} .settings`);
    await view.waitForDisplayed({ timeout: 5_000 });
    await view.$("[role='tablist'][aria-label='Settings']").$("button=Global").click();
    const select = view.$("select[aria-label='Theme']");
    await select.waitForDisplayed({ timeout: 5_000 });
    expect(await select.getValue()).toBe("light");
    await select.selectByVisibleText("Dark");
    await expectSaved();
    await expectWindowTheme("dark", 2_000);
    await expectTerminalsTheme("dark");
  });
});
