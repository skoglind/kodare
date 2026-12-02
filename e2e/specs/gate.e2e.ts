// T-INV-11 (SEC-07, DEC-000013 `terminal_gate`): a folder Kodare has never opened gets no shells until the user
// answers in the terminal panes. "Not now" leaves them stopped; "Start terminals" starts them for this session only
// (the next open asks again); "Trust and start" trusts the project (D-135), and later opens start at once.
//
// The specs' own folders (alpha, beta, gamma) are marked as opened before (wdio.conf.ts); this spec opens a new one.
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { E2E_APPLICATION, E2E_PROJECTS, E2E_TMP } from "../paths";

const DELTA = join(E2E_TMP, "projects", "delta");
const D = "[aria-label='delta']";
const pane = (role: "claude" | "personal") => `${D} [data-terminal-role='${role}']`;

/**
 * Restarts the app with beta (a known folder) and delta on the command line, delta last and so active. Beta is named
 * rather than left to the saved session: the first session of this spec may end before it saved app.json.
 */
async function openDelta() {
  await browser.reloadSession({
    "tauri:options": { application: E2E_APPLICATION, args: [E2E_PROJECTS[1]!, DELTA] },
  } as WebdriverIO.Capabilities);
  await $(`.project${D}:not([hidden])`).waitForExist({ timeout: 15_000 });
}

async function waitForFile(path: string): Promise<string> {
  await browser.waitUntil(() => existsSync(path) && readFileSync(path, "utf8").length > 0, {
    timeout: 10_000,
    timeoutMsg: `${path} was not written`,
  });
  return readFileSync(path, "utf8").trim();
}

async function typeIn(role: "claude" | "personal", text: string) {
  await $(`${pane(role)} .terminal__xterm`).click();
  for (const ch of text) await browser.keys([ch]);
  await browser.keys(["Enter"]);
}

describe("T-INV-11: the terminal gate for an unknown folder", () => {
  before(() => {
    mkdirSync(DELTA, { recursive: true });
  });

  it("asks before the shells start; nothing runs until the answer", async () => {
    await openDelta();
    for (const role of ["claude", "personal"] as const) {
      await $(`${pane(role)} .terminal-gate`).waitForDisplayed({ timeout: 10_000 });
      await expect($(`${pane(role)} .terminal-gate`)).toHaveText(
        expect.stringContaining("Start the terminals in this folder?"),
      );
      expect(await $(`${pane(role)} .terminal__xterm`).isExisting()).toBe(false);
    }
    // A known folder in the same window starts as before.
    await $("[aria-label='beta'] [data-terminal-role='personal'] .terminal__xterm").waitForExist({
      timeout: 10_000,
    });
  });

  it("Not now keeps them stopped; Start terminals starts them for this session", async () => {
    await $(`${pane("personal")} .terminal-gate`)
      .$("button=Not now")
      .click();
    for (const role of ["claude", "personal"] as const)
      await expect($(`${pane(role)} .terminal-gate`)).toHaveText(
        expect.stringContaining("The terminals have not been started"),
      );
    expect(await $(`${pane("personal")} .terminal__xterm`).isExisting()).toBe(false);
    await $(`${pane("claude")} .terminal-gate`)
      .$("button=Start terminals")
      .click();
    for (const role of ["claude", "personal"] as const)
      await $(`${pane(role)} .terminal__xterm`).waitForExist({ timeout: 10_000 });
    await typeIn("personal", "pwd > gate-started.txt");
    expect(await waitForFile(join(DELTA, "gate-started.txt"))).toBe(realpathSync(DELTA));
  });

  it("asks again on the next open; Trust and start trusts the project, and then it never asks", async () => {
    await openDelta();
    await $(`${pane("personal")} .terminal-gate`).waitForDisplayed({ timeout: 10_000 });
    await $(`${pane("personal")} .terminal-gate`)
      .$("button=Trust and start")
      .click();
    for (const role of ["claude", "personal"] as const)
      await $(`${pane(role)} .terminal__xterm`).waitForExist({ timeout: 10_000 });
    const trust = JSON.parse(
      readFileSync(join(E2E_TMP, "config/kodare/project-trust.json"), "utf8"),
    ) as { projects: { root: string }[] };
    expect(trust.projects.map((p) => p.root)).toContain(realpathSync(DELTA));

    await openDelta();
    await $(`${pane("personal")} .terminal__xterm`).waitForExist({ timeout: 10_000 });
    expect(await $(`${pane("personal")} .terminal-gate`).isExisting()).toBe(false);
    await typeIn("personal", "pwd > gate-trusted.txt");
    expect(await waitForFile(join(DELTA, "gate-trusted.txt"))).toBe(realpathSync(DELTA));
  });
});
