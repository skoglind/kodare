// M13 end-to-end: the usage hook installed and removed from Settings in the isolated HOME (AC-M13-03), and the
// statusbar showing what the real `kodare statusline` wrote (AC-M13-01, -04).
//
// The app starts with alpha and beta (wdio.conf.ts), on a fresh temporary folder per spec: HOME is e2e/.tmp/home,
// XDG_RUNTIME_DIR a short folder that e2e/.tmp/run links to (0700, D-302).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_APPLICATION, E2E_TMP } from "../paths";

const CLAUDE_SETTINGS = join(E2E_TMP, "home/.claude/settings.json");

describe("M13 Claude usage", () => {
  before(() => {
    mkdirSync(join(E2E_TMP, "home/.claude"), { recursive: true });
    writeFileSync(CLAUDE_SETTINGS, JSON.stringify({ model: "opus" }, null, 2));
  });

  it("Settings shows the change, installs only statusLine and removes it again (AC-M13-03)", async () => {
    // Settings is the right panel's own tab (D-095); the ⚙ button is gone (T-CHG-12).
    await $(".project:not([hidden]) [role='tablist'][aria-label='Right panel']")
      .$("button=Settings")
      .click();
    // Claude usage is a global setting: Settings' Global tab (D-110).
    await $(".project:not([hidden]) .settings [role='tablist'][aria-label='Settings']")
      .$("button=Global")
      .click();
    const section = $(".project:not([hidden]) .settings section[aria-labelledby='settings-usage']");
    await expect(section).toHaveText(expect.stringContaining("not installed"), { wait: 5_000 });
    await section.$("button=Show the change…").click();
    await expect(section).toHaveText(expect.stringContaining("(not set)"), { wait: 5_000 });
    await section.$("button=Install").click();
    await expect(section.$("button=Remove")).toExist({ wait: 5_000 });
    const installed = JSON.parse(readFileSync(CLAUDE_SETTINGS, "utf8"));
    expect(installed.model).toBe("opus");
    expect(installed.statusLine.type).toBe("command");
    // The small hook binary next to Kodare (D-090), built with it.
    expect(installed.statusLine.command).toMatch(/\/kodare-statusline'$/);
    await section.$("button=Remove").click();
    await expect(section.$("button=Show the change…")).toExist({ wait: 5_000 });
    expect(JSON.parse(readFileSync(CLAUDE_SETTINGS, "utf8"))).toEqual({ model: "opus" });
  });

  it("the statusbar shows what `kodare statusline` recorded (AC-M13-01, -04)", async function (this: Mocha.Context) {
    // Longer than the 60 s default: the last wait may cover the unfocused refresh interval (below).
    this.timeout(120_000);
    const bar = $("footer[aria-label='Status bar']");
    await expect(bar).toHaveText(expect.stringContaining("Usage N/A"), { wait: 20_000 });
    const resets = Math.round(Date.now() / 1000) + 3600;
    const input = JSON.stringify({
      session_id: "e2e",
      rate_limits: {
        five_hour: { used_percentage: 12, resets_at: resets },
        seven_day: { used_percentage: 34, resets_at: resets + 86_400 },
      },
    });
    const res = spawnSync(E2E_APPLICATION, ["statusline"], {
      input,
      // The app's runtime folder itself: `e2e/.tmp/run` is a link to it (D-302), and `kodare statusline` takes no
      // link for its folder.
      env: {
        ...process.env,
        XDG_RUNTIME_DIR: realpathSync(join(E2E_TMP, "run")),
        HOME: join(E2E_TMP, "home"),
      },
      timeout: 10_000,
    });
    expect(res.status).toBe(0);
    expect(existsSync(join(E2E_TMP, "run/kodare/claude-usage.json"))).toBe(true);
    // The statusbar reads the snapshot every 15 s while the window is focused, every 60 s while it is not. On the
    // virtual display (D-156) the app's window is the only one and keeps the focus; on the host desktop the desktop
    // may move the focus away at any time (seen: a blur at start, the focus back seconds later), so there the wait
    // covers the unfocused interval.
    const wait = process.env.E2E_DISPLAY === "host" ? 75_000 : 20_000;
    await expect(bar).toHaveText(expect.stringContaining("5h 12% · 7d 34%"), { wait });
  });
});
