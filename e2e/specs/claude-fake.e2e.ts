// Kodare typing into Claude Code, end to end with an interactive fake (TASK-000066, T-INV-75c; F-T-M4-15-08): the
// upper terminal starts a script named `claude` (claude.autoStart on, claude.path at it) that stays its foreground
// program — it never `exec`s another one, so the terminal reports `sh …/claude` as Claude Code (pty/claude.rs
// `runs_claude`) — and writes every byte that reaches it to a file. The spec draws Claude Code's screens through it
// (a file it prints) and reads what Kodare typed from that file, as the terminal's canvas cannot be read here.
// - A "❯ 1. Yes / 2. No" question on the screen: the widget's Compact and the close's save line type nothing, no
//   Enter either (F-T-M4-15-02, claudeWorklog.ts's safe-send rules).
// - The Claude widget (D-289, WB-10): Compact while output keeps coming waits ("Waiting for Claude Code to be
//   idle…"); Cancel stops it with nothing typed; once quiet, Compact types `/compact` and Enter.
// - A decision answered in Kodare is told to Claude Code in one line (T-DEC-07, D-293, D-294).
// - The close (T-M4-15, REQ-WLOG-04): the save line names the worklog; the fake writes it, the close goes on.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { E2E_APPLICATION, E2E_DECISION_CLI, E2E_PROJECTS, E2E_TMP } from "../paths";

const [ALPHA, BETA] = [E2E_PROJECTS[0]!, E2E_PROJECTS[1]!];
const B = "[aria-label='beta']";
const AIWS = join(BETA, "workspace");
const WORKLOG = join(AIWS, "worklog/worklog.md");
/** The fake's folder: its program, what reached it (`input`), the screen to draw next (`screen`), `busy`. */
const FAKE = join(E2E_TMP, "fake-claude");
const INPUT = join(FAKE, "input");
const SAVED_ENTRY = "- fake Claude Code: status saved";

/**
 * The fake Claude Code. Not on a terminal (the Agents source runs `claude.path` with its own arguments) it ends at
 * once; in another project than beta (alpha's upper terminal starts it too) it only reads. In beta: no echo, no line editing (every byte is passed on as it comes), and `cat` appends the bytes to
 * `input`. A loop in the background draws `screen` once it appears, prints a dot every 0.2 s while `busy` exists
 * (output that keeps the terminal from being quiet), and, once the save line has arrived, appends an entry to the
 * worklog as Claude Code would.
 */
const fakeClaude = () => `#!/bin/sh
[ -t 0 ] || exit 0
[ "$(pwd -P)" = '${realpathSync(BETA)}' ] || { cat > /dev/null; exit 0; }
d='${FAKE}'
stty -icanon -echo
printf '\\033[2J\\033[H Fake Claude Code\\n > '
(
  while :; do
    if [ -f "$d/screen" ]; then cat "$d/screen"; rm -f "$d/screen"; fi
    if [ -f "$d/busy" ]; then printf .; fi
    if [ ! -f "$d/saved" ] && grep -q 'Kodare is about to close' "$d/input" 2>/dev/null; then
      printf '\\n${SAVED_ENTRY}\\n' >> '${WORKLOG}'
      : > "$d/saved"
    fi
    sleep 0.2
  done
) &
cat >> "$d/input"
`;

/** Claude Code's permission question, as it draws it: the cursor on "1. Yes", "2. No" below, the footer. */
const QUESTION =
  "\x1b[2J\x1b[H Do you want to make this edit to notes.txt?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel\n";
/** Its prompt again. */
const PROMPT = "\x1b[2J\x1b[H Fake Claude Code\n > ";

const input = () => (existsSync(INPUT) ? readFileSync(INPUT, "utf8") : "");

/**
 * Has the fake draw `text` and waits until it did (it removes the file once drawn), and a moment more for the output
 * to reach the terminal's screen, which the safe-send rules read.
 */
async function draw(text: string) {
  const file = join(FAKE, "screen");
  writeFileSync(file, text);
  await browser.waitUntil(() => !existsSync(file), {
    timeout: 5_000,
    timeoutMsg: "the fake Claude Code did not draw its screen",
  });
  await browser.pause(1_000);
}

const claudeWidget = () => $(`${B} section.widget[aria-labelledby$='-claude-title']`);
const question = () => $("[role='alertdialog']");

async function showWorkspace() {
  await $(`.tab__label[title='${BETA}']`).click();
  await $(B).$("button=Workspace").click();
  await claudeWidget().waitForExist({ timeout: 10_000 });
}

/** Clicks Compact in the Claude widget (scrolled into view first). */
async function compact() {
  const button = claudeWidget().$("button=Compact");
  await button.scrollIntoView({ block: "center" });
  await expect(button).toBeEnabled({ wait: 15_000 });
  await button.click();
}

/** Runs the decision CLI as Claude Code would in beta (m7.e2e.ts). */
function decisionCli(args: string[]) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: join(E2E_TMP, "home"),
    XDG_CONFIG_HOME: join(E2E_TMP, "config"),
    XDG_DATA_HOME: join(E2E_TMP, "data"),
    XDG_STATE_HOME: join(E2E_TMP, "state"),
    KODARE_AIWS: AIWS,
  };
  delete env.DBUS_SESSION_BUS_ADDRESS;
  return spawnSync(E2E_DECISION_CLI, args, { cwd: BETA, env, encoding: "utf8" });
}

const DECISION = `schema_version: 1
category: product
title: Tell Claude about it
priority: normal
blocking: []
context:
  description: A small choice.
  why_human_input: Yours to decide.
  impact: Little.
questions:
  - id: pick
    header: Pick
    prompt: Which one?
    type: single
    options:
      - { id: one, label: One }
      - { id: two, label: Two }
`;

describe("Kodare typing into an interactive (fake) Claude Code (TASK-000066, F-T-M4-15-08)", () => {
  before(async () => {
    mkdirSync(FAKE, { recursive: true });
    rmSync(INPUT, { force: true });
    writeFileSync(join(FAKE, "claude"), fakeClaude());
    chmodSync(join(FAKE, "claude"), 0o755);
    // Claude Code starts in the upper terminal with the fake.
    const globalFile = join(E2E_TMP, "config/kodare/settings.json");
    const global = JSON.parse(readFileSync(globalFile, "utf8"));
    global.claude.autoStart = true;
    global.claude.path = join(FAKE, "claude");
    writeFileSync(globalFile, JSON.stringify(global));
    // A decisions folder, so a decision can be created.
    mkdirSync(join(AIWS, "decisions"), { recursive: true });
    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [ALPHA, BETA] },
    } as WebdriverIO.Capabilities);
    await $(".project[aria-label='beta']:not([hidden])").waitForExist({ timeout: 15_000 });
    await browser.waitUntil(() => existsSync(INPUT), {
      timeout: 15_000,
      timeoutMsg: "the fake Claude Code did not start in beta's upper terminal",
    });
    await showWorkspace();
  });

  it("a question on the screen: Compact types nothing, no Enter either", async () => {
    await draw(QUESTION);
    await compact();
    await expect(claudeWidget().$("[role='alert']")).toHaveText(
      expect.stringContaining("Claude Code is asking a question; nothing was typed"),
      { wait: 10_000 },
    );
    expect(input()).toBe("");
  });

  it("Compact waits while output comes; Cancel types nothing; once quiet it types /compact and Enter (D-289)", async () => {
    await draw(PROMPT);
    writeFileSync(join(FAKE, "busy"), "");
    // The dots have started (else the terminal was quiet as Compact is clicked, and it types at once).
    await browser.pause(1_000);
    await compact();
    const waiting = claudeWidget().$(".claude__waiting");
    await expect(waiting).toHaveText(
      expect.stringContaining("Waiting for Claude Code to be idle"),
      {
        wait: 5_000,
      },
    );
    const cancel = waiting.$("button=Cancel");
    await cancel.scrollIntoView({ block: "center" });
    await cancel.click();
    await expect(claudeWidget().$("[role='status']")).toHaveText("Cancelled; nothing was typed.", {
      wait: 5_000,
    });
    await expect(waiting).not.toExist();
    expect(input()).toBe("");

    rmSync(join(FAKE, "busy"));
    await compact();
    await expect(claudeWidget()).toHaveText(
      expect.stringContaining("Typed /compact in the Claude Code terminal."),
      { wait: 15_000 },
    );
    // The text, then its Enter (a CR, which the terminal turns into a newline).
    await browser.waitUntil(() => input() === "/compact\n", {
      timeout: 5_000,
      timeoutMsg: `the fake got ${JSON.stringify(input())}, not "/compact\\n"`,
    });
  });

  it("a decision answered in Kodare is told to Claude Code in one line (T-DEC-07, D-293)", async () => {
    writeFileSync(join(FAKE, "draft.yaml"), DECISION);
    const made = decisionCli(["new", join(FAKE, "draft.yaml")]);
    expect(made.status).toBe(0);
    const id = /DEC-\d{6}/.exec(made.stdout)?.[0];
    expect(id).toBeDefined();
    const row = $(`${B} [data-decision-row='${id}']`);
    await row.waitForExist({ timeout: 10_000 });
    const notice = $(`[data-decision-notice='${id}']`);
    if (await notice.isExisting()) await notice.$(".notice__dismiss").click();
    await row.scrollIntoView({ block: "center" });
    await row.click();
    const doc = $(`${B} .decision__doc`);
    await expect(doc.$(".decision__id")).toHaveText(id!, { wait: 10_000 });
    await doc
      .$(".decision-form section[data-question='pick']")
      .$("[role='radio'][aria-label^='One']")
      .click();
    await doc.$("button=Review answer…").click();
    const confirm = $("[role='alertdialog'].decision-confirm");
    await confirm.waitForDisplayed({ timeout: 5_000 });
    await confirm.$("button=Save answer").click();
    const line = `Kodare: ${id} answered — read it with \`kodare-decision show ${id}\`.\n`;
    await browser.waitUntil(() => input() === `/compact\n${line}`, {
      timeout: 20_000,
      timeoutMsg: `the fake got ${JSON.stringify(input())}, not the decision's line`,
    });
  });

  it("keys answering Claude Code's folder-trust question leave the prompt clean (TASK-000086)", async () => {
    // As the real Claude Code draws it for a folder new to it: "No, exit" chosen, no numbers.
    await draw(
      "\x1b[2J\x1b[H Accessing workspace:\r\n\r\n /tmp/x\r\n\r\n Quick safety check: Is this a project you" +
        " created or one you trust?\r\n\r\n \u276f No, exit\r\n   Yes, I trust this folder\r\n\r\n" +
        " Enter to confirm \u00b7 Esc to cancel\r\n",
    );
    const before = input().length;
    await $(`${B} [data-terminal-role='claude'] .xterm-screen`).click();
    await browser.keys("ArrowDown");
    await browser.pause(500);
    await browser.keys("Enter");
    await browser.pause(500);
    // What reached Claude Code for those two keys (logged for the record).
    console.log(`TRUSTKEYS ${JSON.stringify(input().slice(before))}`);
    await draw(PROMPT);
    await compact();
    await expect(claudeWidget()).toHaveText(
      expect.stringContaining("Typed /compact in the Claude Code terminal."),
      { wait: 15_000 },
    );
  });

  it("closing beta: with a question on the screen the save line is not typed; without one it is, and the worklog is written (F-T-M4-15-08)", async () => {
    const before = input();
    const worklog = readFileSync(WORKLOG, "utf8");
    await draw(QUESTION);
    await $("button[aria-label='Close beta']").click();
    await question().waitForExist({ timeout: 5_000 });
    // Claude Code runs (no hooks to say it is idle): the running-jobs question lists it.
    await expect(question()).toHaveText(expect.stringContaining("Claude Code"));
    await question().$("button=Close anyway").click();
    await expect(question()).toHaveText(expect.stringContaining("Claude's status was not saved"), {
      wait: 15_000,
    });
    await expect(question()).toHaveText(
      expect.stringContaining("Claude Code is asking a question"),
    );
    await question().$("button=Cancel").click();
    await expect($("button[aria-label='Close beta']")).toExist();
    expect(input()).toBe(before);
    expect(readFileSync(WORKLOG, "utf8")).toBe(worklog);

    await draw(PROMPT);
    await $("button[aria-label='Close beta']").click();
    await question().waitForExist({ timeout: 5_000 });
    await question().$("button=Close anyway").click();
    // The fake writes the worklog when the line arrives; the close waits for that and 3 s of quiet.
    await $("button[aria-label='Close beta']").waitForExist({ reverse: true, timeout: 30_000 });
    expect(input()).toBe(
      `${before}Kodare is about to close: bring workspace/worklog/worklog.md up to date now (rewrite ` +
        `"Current state", append an entry saying how to resume), then stop and wait.\n`,
    );
    expect(readFileSync(WORKLOG, "utf8")).toBe(`${worklog}\n${SAVED_ENTRY}\n`);
  });
});
