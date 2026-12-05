// M10 end-to-end coverage: the Claude Code CLI in Settings (T-M10-01, AC-M10-01), with a fake `claude` named by the
// global `claude.path` (tests never run the real CLI).
//
// The app starts with alpha and beta (wdio.conf.ts).
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_PROJECTS, E2E_TMP } from "../paths";

const FAKE = join(E2E_TMP, "fake-claude");

describe("M10 Claude Code CLI", () => {
  before(() => {
    writeFileSync(
      FAKE,
      `#!/bin/sh
case "$1" in
  --version) echo "9.8.7 (Claude Code)" ;;
  agents) echo '[{"id":"x1","name":"demo","state":"working","cwd":"${E2E_PROJECTS[1]}"}]' ;;
esac
`,
    );
    chmodSync(FAKE, 0o755);
    writeFileSync(
      join(E2E_TMP, "config/kodare/settings.json"),
      JSON.stringify({ claude: { autoStart: false, autoInstall: false, path: FAKE } }),
    );
  });

  it("Settings shows the configured claude, its version, and Test runs claude agents --json (AC-M10-01)", async () => {
    // Settings is the right panel's own tab (D-095); the ⚙ button is gone (T-CHG-12).
    await $(".project:not([hidden]) [role='tablist'][aria-label='Right panel']")
      .$("button=Settings")
      .click();
    // Claude Code is a global setting: Settings' Global tab (D-110).
    await $(".project:not([hidden]) .settings [role='tablist'][aria-label='Settings']")
      .$("button=Global")
      .click();
    // The Claude Code CLI is in Global › Advanced, collapsed until opened (TASK-000112).
    const toggle = $(".project:not([hidden]) .settings button.settings__advanced-toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    const section = $(
      ".project:not([hidden]) .settings section[aria-labelledby='settings-claude']",
    );
    // The program's path is shortened in the middle; the whole path is its tooltip.
    await expect(section.$(".settings__path-text")).toHaveAttribute("title", FAKE, {
      wait: 10_000,
    });
    await expect(section).toHaveText(expect.stringContaining("9.8.7"), { wait: 5_000 });
    await section.$("button=Test").click();
    await expect(section.$("[role='status']")).toHaveText(
      expect.stringContaining("answered: 1 session"),
      { wait: 10_000 },
    );
  });

  it("the Agents widget lists the session in its project (AC-M10-05)", async () => {
    const BETA = E2E_PROJECTS[1]!;
    await $(`.tab__label[title='${BETA}']`).click();
    const B = "[aria-label='beta']";
    await $(B).$("button=Workspace").click();
    const widget = $(`${B} section.widget[aria-labelledby$='-agents-title']`);
    // Read from the DOM: WebKit's WebDriver leaves out the text of ellipsis-clipped elements (layout checked: the
    // name is 220 px wide).
    // The source may hold an answer from before the fake was configured (polled every 15 s): asked again, until the
    // session shows — under load one refresh was seen to still answer "no sessions" (a second one then listed it).
    await browser.waitUntil(
      async () => {
        await $(`${B} button[aria-label='Refresh Agents']`).click();
        return widget
          .$(".agents__name")
          .waitForExist({ timeout: 3_000 })
          .catch(() => false);
      },
      { timeout: 15_000, timeoutMsg: "the Agents widget did not list the session" },
    );
    await expect(widget.$(".agents__name")).toHaveProperty("textContent", "demo");
    await expect(widget).toHaveText(expect.stringContaining("working"));
    // The header counts what the list shows (T-CHG-19).
    await expect(widget.$(".widget__count")).toHaveText("1");
  });

  it("the statusbar counts beta's busy session (AC-M10-08)", async () => {
    await expect($("footer[aria-label='Status bar']")).toHaveText(
      expect.stringContaining("Claude: 1 busy"),
      { wait: 10_000 },
    );
  });
});
