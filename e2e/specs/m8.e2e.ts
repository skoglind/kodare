// M8 end-to-end (TASK-000071, AC-M8-07 E, AC-M8-08 E; TASK-000073, AC-M8-13 / -14 / -15): Settings › This project ›
// Kodare in this project (TASK-000111) shows Kodare's parts of a project — the AI workspace, KODARE.md, the CLAUDE.md
// block — with their states; "Create" makes a file that does not exist; opening a project changed nothing
// (auto-install is off by default). Then the initialization: the preview shows the exact line; with an idle shell in the upper terminal,
// "Start Claude Code with this line" starts a (fake) Claude Code with it as its first prompt — nothing typed into the
// shell — and Kodare writes `running` into init-status.json, the setup decision once, and the Activity row. Beta has
// the AI workspace `workspace/` (wdio.conf.ts) and neither file.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_APPLICATION, E2E_PROJECTS, E2E_TMP } from "../paths";
import { expectSaved } from "../helpers";

const BETA = E2E_PROJECTS[1]!;
const GAMMA = E2E_PROJECTS[2]!;
const B = "[aria-label='beta']";

describe("M8 — the integration view", () => {
  it("shows each part's state; opening created nothing; Create writes KODARE.md (AC-M8-07, -08)", async () => {
    // Auto-install is off: the open check wrote nothing.
    expect(existsSync(join(BETA, "KODARE.md"))).toBe(false);
    expect(existsSync(join(BETA, "CLAUDE.md"))).toBe(false);
    await $(`.tab__label[title='${BETA}']`).click();
    await $(`${B} [role='tablist'][aria-label='Right panel']`).$("button=Settings").click();
    const view = $(`${B} section[aria-labelledby='settings-project-integration']`);
    await view.waitForDisplayed({ timeout: 10_000 });
    await expect(view).toHaveText(expect.stringContaining("workspace is ready"), { wait: 10_000 });
    await expect(view).toHaveText(expect.stringContaining("KODARE.md does not exist"));
    await expect(view).toHaveText(expect.stringContaining("CLAUDE.md does not exist"));
    // One step each with its one action (TASK-000111): Create.
    await expect(view.$("button=Create CLAUDE.md")).toExist();
    await view.$("button=Create KODARE.md").click();
    // A success is the green notice at the bottom right (TASK-000085).
    await expectSaved("KODARE.md created.", 10_000);
    expect(readFileSync(join(BETA, "KODARE.md"), "utf8")).toContain("# Working in Kodare");
    await expect(view).toHaveText(expect.stringContaining("KODARE.md is up to date"), {
      wait: 10_000,
    });
    // The other file is still not there: nothing is written by looking.
    expect(existsSync(join(BETA, "CLAUDE.md"))).toBe(false);
  });

  it("delivers the initialization after a preview: Claude Code starts with the line; running, setup decision, Activity (AC-M8-13, -14, -15)", async () => {
    // A fake Claude Code that writes down its arguments and stays (named `claude`, so the terminal reports it).
    const fakeDir = join(E2E_TMP, "fake-claude");
    mkdirSync(fakeDir, { recursive: true });
    const fake = join(fakeDir, "claude");
    const args = join(E2E_TMP, "claude-args.txt");
    // No `exec`: the process stays `sh …/claude`, which the terminal reports as Claude Code. Not on a terminal (the
    // Agents source runs it with its own arguments) it ends at once: a loop there would outlive the run (TASK-000066).
    writeFileSync(
      fake,
      `#!/bin/sh\n[ -t 0 ] || exit 0\nprintf '%s\\n' "$@" > '${args}'\nwhile :; do sleep 60; done\n`,
    );
    chmodSync(fake, 0o755);
    const globalFile = join(E2E_TMP, "config/kodare/settings.json");
    const global = JSON.parse(readFileSync(globalFile, "utf8"));
    global.claude.path = fake;
    writeFileSync(globalFile, JSON.stringify(global));
    // A decisions folder, so the setup decision can be created.
    mkdirSync(join(BETA, "workspace/decisions"), { recursive: true });

    const view = $(`${B} section[aria-labelledby='settings-project-integration']`);
    await expect(view).toHaveText(expect.stringContaining("Not initialized yet"), {
      wait: 10_000,
    });
    await view.$("button=Initialize…").click();
    const card = $(`${B} [role='alertdialog']`);
    await card.$("pre.settings__line").waitForDisplayed({ timeout: 10_000 });
    const line =
      "Read .kodare/prompts/workspace-init.md in the project root folder and follow the instructions in it.";
    await expect(card.$("pre.settings__line")).toHaveText(line);
    // Nothing is sent before the click (AC-M8-13): the prompt is only rendered. (The Agents source may run the fake
    // with its own arguments meanwhile; the line is not among them.)
    expect(existsSync(args) && readFileSync(args, "utf8").includes(line)).toBe(false);
    expect(existsSync(join(BETA, ".kodare/prompts/workspace-init.md"))).toBe(true);
    await card.$("button=Start Claude Code with this line").click();
    await browser.waitUntil(() => existsSync(args) && readFileSync(args, "utf8").includes(line), {
      timeout: 15_000,
      timeoutMsg: "the fake Claude Code did not get the line as its first prompt",
    });
    const status = JSON.parse(
      readFileSync(join(BETA, "workspace/.kodare/init-status.json"), "utf8"),
    );
    expect(status).toMatchObject({ version: 1, state: "running", by: "kodare" });
    const decision = readFileSync(
      join(BETA, "workspace/decisions/DEC-000001.decision.yaml"),
      "utf8",
    );
    expect(decision).toContain("x_kodare_setup: true");
    expect(readFileSync(join(BETA, ".kodare/activity.jsonl"), "utf8")).toContain(
      "initialization.delivered",
    );
    await expect(view).toHaveText(expect.stringContaining("Running since"), { wait: 15_000 });
  });
  it("a folder new to Kodare gets the Kodare layout and the set-up dialog; Set up creates its folders and files (TASK-000078, TASK-000065)", async () => {
    // gamma is an empty folder Kodare has never opened.
    expect(existsSync(join(GAMMA, ".kodare"))).toBe(false);
    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [GAMMA] },
    } as WebdriverIO.Capabilities);
    await $("#app-root").waitForExist({ timeout: 10_000 });
    // The Kodare layout: `.kodare/` is the AI workspace, nothing of it in Git.
    await browser.waitUntil(() => existsSync(join(GAMMA, ".kodare/settings.json")), {
      timeout: 10_000,
      timeoutMsg: "gamma has no .kodare/settings.json",
    });
    expect(JSON.parse(readFileSync(join(GAMMA, ".kodare/settings.json"), "utf8"))).toEqual({
      aiWorkspace: { directory: ".kodare" },
    });
    expect(readFileSync(join(GAMMA, ".kodare/.gitignore"), "utf8")).toBe("*\n");
    const dialog = $(".notice-strip .setup-offer");
    await dialog.waitForDisplayed({ timeout: 10_000 });
    await expect(dialog).toHaveText(expect.stringContaining("Set gamma up for Kodare?"));
    await dialog.$("button=Set up").click();
    await browser.waitUntil(() => existsSync(join(GAMMA, ".claude/CLAUDE.md")), {
      timeout: 15_000,
      timeoutMsg: "the set-up did not create .claude/CLAUDE.md",
    });
    for (const f of ["INDEX.md", "tasks/INDEX.md", "decisions/README.md", "memory/INDEX.md"])
      expect(existsSync(join(GAMMA, ".kodare", f))).toBe(true);
    expect(readFileSync(join(GAMMA, ".claude/CLAUDE.md"), "utf8")).toContain(
      "@../.kodare/KODARE.md",
    );
    expect(readFileSync(join(GAMMA, ".kodare/KODARE.md"), "utf8")).toContain("## Working method");
    // Nothing of Kodare's in the project's own root but `.claude/` and `.kodare/`.
    expect(existsSync(join(GAMMA, "KODARE.md"))).toBe(false);
    expect(existsSync(join(GAMMA, "CLAUDE.md"))).toBe(false);
    await expect($(".notice-strip .setup-offer")).not.toBeExisting({ wait: 5_000 });
  });
});
