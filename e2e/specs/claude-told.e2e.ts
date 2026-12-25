// Kodare typing into Claude Code, with an interactive fake (`fakeClaude.ts`).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AIWS,
  claudeWidget,
  draw,
  event,
  FAKE,
  input,
  PROMPT,
  QUESTION,
  SAVED_ENTRY,
  showWorkspace,
  startFakeClaude,
  WORKLOG,
} from "../fakeClaude";
import { cliEnv, showLeftTab } from "../helpers";
import { AIWS_DIR, E2E_DECISION_CLI, E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";

const question = () => $("[role='alertdialog']");

async function compact() {
  const button = claudeWidget().$("button=Compact");
  await button.scrollIntoView({ block: "center" });
  await expect(button).toBeEnabled({ wait: 15_000 });
  await button.waitUntil(async () => (await button.getAttribute("aria-busy")) === null);
  await button.click();
}

/** As Claude Code would in beta. */
function decisionCli(args: string[]) {
  const env = cliEnv(AIWS);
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

/** Returns the decision's id. */
function newDecision(): string {
  writeFileSync(join(FAKE, "draft.yaml"), DECISION);
  const made = decisionCli(["new", join(FAKE, "draft.yaml")]);
  expect(made.status).toBe(0);
  const id = /DEC-\d{6}/.exec(made.stdout)?.[0];
  expect(id).toBeDefined();
  return id!;
}

/** Returns the decision's id. */
async function answerDecision(): Promise<string> {
  const id = newDecision();
  await showLeftTab(B, "Decisions");
  const row = $(`${B} [data-decision-row='${id}']`);
  await row.waitForExist({ timeout: 10_000 });
  const notice = $(`[data-decision-notice='${id}']`);
  if (await notice.isExisting()) await notice.$(".notice__dismiss").click();
  await row.scrollIntoView({ block: "center" });
  await row.click();
  const doc = $(`${B} .decision__doc`);
  await expect(doc.$(".decision__id")).toHaveText(id, { wait: 10_000 });
  await doc
    .$(".decision-form section[data-question='pick']")
    .$("[role='radio'][aria-label^='One']")
    .click();
  await doc.$("button=Review answer…").click();
  const confirm = $("[role='alertdialog'].decision-confirm");
  await confirm.waitForDisplayed({ timeout: 5_000 });
  await confirm.$("button=Save answer").click();
  return id;
}

const decisionLine = (id: string) =>
  `Kodare: ${id} answered — read it with \`kodare-decision show ${id}\`.`;

describe("Kodare typing into an interactive (fake) Claude Code", () => {
  before(async () => {
    // A decision can only be created where a decisions folder is.
    mkdirSync(join(AIWS, "decisions"), { recursive: true });
    await startFakeClaude();
    await showWorkspace();
  });

  it("a question on the screen: Compact types nothing, no Enter either", async () => {
    await draw(QUESTION);
    await compact();
    await expect(claudeWidget().$("[role='alert']")).toHaveText(
      expect.stringContaining("Claude Code is asking a question"),
      { wait: 10_000 },
    );
    expect(input()).toBe("");
  });

  it("a decision answered in Kodare is told to Claude Code in one line", async () => {
    await draw(PROMPT);
    const line = `${decisionLine(await answerDecision())}\n`;
    await browser.waitUntil(() => input() === line, {
      timeout: 20_000,
      timeoutMsg: `the fake got ${JSON.stringify(input())}, not the decision's line`,
    });
    await expect($(`${B} .decision__doc`)).toHaveText(
      expect.stringContaining("Claude Code has been told"),
      { wait: 10_000 },
    );
  });

  it("a permission question: a box leads to the terminal, where nothing is typed, and goes when it is answered", async () => {
    const before = input();
    await showWorkspace();
    await showLeftTab(B, "Files");
    await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
    await event("PreToolUse");
    await event("PermissionRequest");
    const notice = $("[data-asking-notice]");
    const show = notice.$("button=Show in the terminal");
    await show.waitForExist({ timeout: 10_000 });
    await show.click();
    await browser.waitUntil(() =>
      browser.execute(() => !!document.activeElement?.closest("[data-terminal-role='claude']")),
    );
    await event("PostToolUse");
    // The box itself: a button in a box that is gone cannot be looked up.
    await notice.waitForExist({ reverse: true, timeout: 10_000 });
    expect(input()).toBe(before);
  });

  it("a decision answered while its hooks report: given by the hook beside the next tool result, nothing typed", async () => {
    const before = input();
    await event("UserPromptSubmit");
    const line = decisionLine(await answerDecision());
    const said = () => readFileSync(join(FAKE, "said"), "utf8");
    // Put in line for the hook a moment after the answer: tool results come until one carries it.
    await browser.waitUntil(async () => (await event("PostToolUse"), said().includes(line)), {
      timeout: 20_000,
      interval: 500,
      timeoutMsg: "the hook did not give the decision's line",
    });
    await event("PostToolUse");
    expect(said().split('"systemMessage"')).toHaveLength(2);
    expect(input()).toBe(before);
  });

  it("closing beta: with a question on the screen the save line is not typed; without one it is, and the worklog is written", async () => {
    // Without hooks: only the screen says what Claude Code does.
    await event("SessionEnd");
    const before = input();
    const worklog = readFileSync(WORKLOG, "utf8");
    await draw(QUESTION);
    await $("button[aria-label='Close beta']").click();
    await question().waitForExist({ timeout: 5_000 });
    await expect(question()).toHaveText(expect.stringContaining("Claude Code"));
    await question().$("button=Close anyway").click();
    await expect(question()).toHaveText(expect.stringContaining("The worklog was not saved"), {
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
    await $("button[aria-label='Close beta']").waitForExist({ reverse: true, timeout: 30_000 });
    expect(input()).toBe(
      `${before}Kodare is about to close: bring ${AIWS_DIR}/worklog/worklog.md up to date now (rewrite ` +
        `"Current state", append an entry saying how to resume), then stop and wait.\n`,
    );
    expect(readFileSync(WORKLOG, "utf8")).toBe(`${worklog}\n${SAVED_ENTRY}\n`);
  });
});
