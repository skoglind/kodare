// A folder Kodare has never opened gets no shells until the user answers at the top of the window. The
// specs' own folders are marked as opened before, so this one opens a new one.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { openKodare, typeKeys } from "../helpers";
import { E2E_PROJECTS, E2E_TMP } from "../paths";

const DELTA = join(E2E_TMP, "projects", "delta");
const D = "[aria-label='delta']";
const pane = (role: "claude" | "personal") => `${D} [data-terminal-role='${role}']`;

/**
 * Delta last, and so active. Beta is named, not left to the saved session: the spec's first session
 * may end before it saved app.json.
 */
async function openDelta() {
  await openKodare(E2E_PROJECTS[1]!, DELTA);
  await $(`.project${D}:not([hidden])`).waitForExist({ timeout: 15_000 });
}

/** The trust question is first, alone, and Kodare has written nothing in the folder. */
async function trustFolder() {
  const trust = $(".notice-strip .trust-notice");
  await trust.waitForDisplayed({ timeout: 10_000 });
  expect(await $(".notice-strip .setup-offer").isExisting()).toBe(false);
  expect(existsSync(join(DELTA, ".kodare"))).toBe(false);
  await trust.$("button=Trust").click();
  await trust.waitForExist({ reverse: true, timeout: 10_000 });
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
  await typeKeys(text);
  await browser.keys(["Enter"]);
}

describe("the terminal gate for an unknown folder", () => {
  before(() => {
    mkdirSync(DELTA, { recursive: true });
  });

  it("asks before the shells start; nothing runs until the answer", async () => {
    await openDelta();
    for (const role of ["claude", "personal"] as const) {
      await $(`${pane(role)} .terminal-gate`).waitForDisplayed({ timeout: 10_000 });
      await expect($(`${pane(role)} .terminal-gate`)).toHaveText("Waiting for your answer above.");
      expect(await $(`${pane(role)} .terminal__xterm`).isExisting()).toBe(false);
    }
    // A known folder in the same window starts as before.
    await $("[aria-label='beta'] [data-terminal-role='personal'] .terminal__xterm").waitForExist({
      timeout: 10_000,
    });
  });

  it("asks again on the next open; after Trust it asks about the set-up, which only Claude Code waits for; Set up makes its files", async () => {
    await openDelta();
    await $(`${pane("personal")} .terminal-gate`).waitForDisplayed({ timeout: 10_000 });
    await trustFolder();
    await $(`${pane("personal")} .terminal__xterm`).waitForExist({ timeout: 10_000 });
    const setup = $(".notice-strip .setup-offer");
    await setup.waitForDisplayed({ timeout: 10_000 });
    await expect($(`${pane("claude")} .terminal-gate`)).toHaveText(
      "Claude Code starts when you have answered above.",
    );
    expect(await $(`${pane("claude")} .terminal__xterm`).isExisting()).toBe(false);
    // The trust made Kodare's own records; the rest waits for "Set up".
    expect(readdirSync(join(DELTA, ".kodare")).sort()).toEqual([
      ".gitignore",
      "owner.json",
      "project.json",
      "settings.json",
    ]);
    await setup.$("button=Set up").click();
    await $(`${pane("claude")} .terminal__xterm`).waitForExist({ timeout: 15_000 });
    expect(existsSync(join(DELTA, ".claude/CLAUDE.md"))).toBe(true);
    for (const made of ["INDEX.md", "tasks/INDEX.md", "decisions/README.md", "memory/INDEX.md"])
      expect(existsSync(join(DELTA, ".kodare", made))).toBe(true);
    // Nothing of Kodare's in the project's root but `.claude/` and `.kodare/`.
    expect(existsSync(join(DELTA, "KODARE.md"))).toBe(false);
    expect(existsSync(join(DELTA, "CLAUDE.md"))).toBe(false);
    const trust = JSON.parse(
      readFileSync(join(E2E_TMP, "config/kodare/project-trust.json"), "utf8"),
    ) as { projects: { root: string }[] };
    expect(trust.projects.map((p) => p.root)).toContain(realpathSync(DELTA));

    await openDelta();
    await $(`${pane("personal")} .terminal__xterm`).waitForExist({ timeout: 10_000 });
    expect(await $(`${pane("personal")} .terminal-gate`).isExisting()).toBe(false);
    // Answered: the question does not come again.
    await $(`${pane("claude")} .terminal__xterm`).waitForExist({ timeout: 10_000 });
    expect(await $(".notice-strip .setup-offer").isExisting()).toBe(false);
    await typeIn("personal", "pwd > gate-trusted.txt");
    expect(await waitForFile(join(DELTA, "gate-trusted.txt"))).toBe(realpathSync(DELTA));
  });
});
