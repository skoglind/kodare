// The website and manual screenshots, taken from a real Kodare build (../shots.conf.ts): PNG
// masters in $SHOTS_OUT, dark but the last; build/site-screenshots.sh converts them. The run
// follows Claude Code through Kodare's own hook state file, not fixed waits.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { doubleClick, drag, keysClosingWindow, setGlobal, showLeftTab } from "../helpers";
import { E2E_TMP } from "../paths";
import { DEMO_ROOT, JIRA, REAL_CLAUDE } from "../shots.conf";
import { startJiraDemo } from "./jiraDemo";

const OUT = process.env.SHOTS_OUT ?? join(E2E_TMP, "shots");
const AURORA = join(DEMO_ROOT, "aurora");
const CIRRUS = join(DEMO_ROOT, "cirrus");
const A = ".project[aria-label='aurora']";
const C = ".project[aria-label='cirrus']";
const row = (path: string, project = A) =>
  $(`${project} [role='tree'][aria-label='Files'] [data-path='${path}']`);
const docTab = (id: string, project = A) => $(`${project} [role='tab'][data-doc-id='${id}']`);
const terminal = (role: "claude" | "personal", project = A) =>
  $(`${project} [data-terminal-role='${role}'] .terminal__xterm`);
const widget = (name: string) => $(`${A} section.widget[aria-labelledby$='-${name}-title']`);
const decisionDoc = () => $(`${A} .decision__doc`);
const question = (id: string) => $(`${A} .decision-form section[data-question='${id}']`);
/** Its title starts with the ID. */
const inboxRow = (id: string) =>
  $(
    `//section[contains(@class,'inbox__list')]//button[contains(@class,'decision-row')][.//span[contains(@class,'decision-row__title')][starts-with(normalize-space(.), '${id}')]]`,
  );

/** Kodare writes it under its runtime folder. */
function claudeState(): { state: string; event: string } | undefined {
  const dir = join(E2E_TMP, "run/kodare/pty");
  if (!existsSync(dir)) return undefined;
  // Aurora's is the only one with a running session until the last shots.
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".state.json"))
    .map((f) => ({ f, at: statSync(join(dir, f), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.at - a.at);
  for (const { f } of files) {
    try {
      const s = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (s.sessionId) return { state: s.state, event: s.event };
    } catch {
      // Being written.
    }
  }
  return undefined;
}

/** In the page: WebDriver's own scrolling refuses elements in a scrolled panel. */
async function reveal(selector: string, block: "start" | "center" | "end" = "start") {
  await browser.execute(
    (sel: string, b: ScrollLogicalPosition) =>
      document.querySelector(sel)?.scrollIntoView({ block: b }),
    selector,
    block,
  );
  await browser.pause(500);
}

/** The same picture under each of `also`. */
async function shot(name: string, ...also: string[]) {
  mkdirSync(OUT, { recursive: true });
  // Notices would cover part of the window.
  for (const d of await $$(".notice__dismiss")) await d.click().catch(() => undefined);
  await browser.pause(800);
  await browser.saveScreenshot(join(OUT, `${name}.png`));
  for (const n of also) copyFileSync(join(OUT, `${name}.png`), join(OUT, `${n}.png`));
}

/** Claude Code's prompt drops keys that arrive all at once. */
async function typeIn(role: "claude" | "personal", text: string, project = A) {
  await terminal(role, project).click();
  for (const ch of text) {
    await browser.keys(ch);
    await browser.pause(35);
  }
  await browser.pause(300);
  await browser.keys("Enter");
}

/**
 * Allows once a read-only command it wants to run for the question ("1. Yes", the preselected
 * answer).
 */
async function waitForAnswer(what: string) {
  if (!REAL_CLAUDE) return;
  await browser.waitUntil(
    async () => {
      const s = claudeState();
      if (s?.state === "asking") {
        await terminal("claude").click();
        await browser.keys("Enter");
        await browser.pause(1_500);
        return false;
      }
      return s?.event === "Stop";
    },
    { timeout: 180_000, interval: 1_000, timeoutMsg: `Claude Code did not finish ${what}` },
  );
}

/** Asks it, and returns once it is at work. */
async function askClaude(text: string) {
  if (!REAL_CLAUDE) return;
  await typeIn("claude", text);
  await browser.waitUntil(() => ["busy", "asking"].includes(claudeState()?.state ?? ""), {
    timeout: 30_000,
  });
}

/** Its question about a new folder has "No, exit" chosen; at an empty prompt the same keys send nothing. */
async function letClaudeTrust(project: string) {
  if (!REAL_CLAUDE) return;
  await terminal("claude", project).click();
  await browser.keys("ArrowDown");
  await browser.pause(300);
  await browser.keys("Enter");
}

/** Kodare's own question for a new folder would cover the top; "Not now": no set-up is asked about. */
async function answerTrust() {
  const button = $("button=Not now");
  if (!(await button.isExisting())) return;
  await button.click();
  await button.waitForExist({ reverse: true, timeout: 5_000 });
}

/** With Ctrl+P. */
async function quickOpen(path: string, project: string) {
  await browser.keys(["Control", "p"]);
  const field = $("input[aria-label='Go to file']");
  await field.waitForDisplayed({ timeout: 5_000 });
  await field.setValue(path);
  await $("[role='dialog'][aria-label='Quick open'] [role='option']").waitForExist({
    timeout: 5_000,
  });
  await browser.pause(300);
  await browser.keys("Enter");
  await docTab(path, project).waitForExist({ timeout: 5_000 });
}

async function openFile(path: string, project = A) {
  // After a second window, or with the PDF view in front, a click on a row sometimes only focuses
  // it: pressed buttons are released first, and a row that did not react gets a double click.
  await browser.releaseActions().catch(() => undefined);
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) {
    const folder = parts.slice(0, i).join("/");
    const expanded = async () =>
      (await row(folder, project).getAttribute("aria-expanded")) === "true";
    const settled = () =>
      browser
        .waitUntil(expanded, { timeout: 2_000 })
        .then(() => true)
        .catch(() => false);
    if (await expanded()) continue;
    await row(folder, project).click();
    for (let attempt = 0; attempt < 2 && !(await settled()); attempt++)
      await doubleClick(row(folder, project));
    if (!(await expanded())) return quickOpen(path, project);
  }
  await row(path, project).waitForExist({ timeout: 5_000 });
  await row(path, project).click();
  const opened = () =>
    docTab(path, project)
      .waitForExist({ timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
  if (await opened()) return;
  await doubleClick(row(path, project));
  await docTab(path, project).waitForExist({ timeout: 5_000 });
}

/** Sized like the main one; returns the main window's handle. */
async function openWindow(button: ChainablePromiseElement, ready: string): Promise<string> {
  const main = await browser.getWindowHandle();
  await button.click();
  await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 2, {
    timeout: 10_000,
    timeoutMsg: "the window did not open",
  });
  await browser.switchToWindow((await browser.getWindowHandles()).find((h) => h !== main)!);
  await $(ready).waitForExist({ timeout: 10_000 });
  await browser.setWindowSize(1600, 1000).catch(() => undefined);
  await browser.pause(800);
  return main;
}

/** Goes back to `main`. */
async function closeWindow(main: string) {
  await keysClosingWindow(["Control", "w"]);
  await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, {
    timeout: 10_000,
    timeoutMsg: "the window did not close",
  });
  await browser.switchToWindow(main);
}

describe("site screenshots of Kodare", () => {
  afterEach(async function () {
    if (this.currentTest?.state !== "failed") return;
    mkdirSync(OUT, { recursive: true });
    await browser.saveScreenshot(join(OUT, "failed.png")).catch(() => undefined);
    writeFileSync(join(OUT, "failed-state.json"), JSON.stringify(claudeState() ?? null));
  });

  let jira: Awaited<ReturnType<typeof startJiraDemo>> | undefined;

  before(async () => {
    await $(`.tab__label[title='${AURORA}']`).click();
    await $(`${A}:not([hidden])`).waitForExist({ timeout: 10_000 });
    await row("README.md").waitForExist({ timeout: 10_000 });
    await answerTrust();
  });

  after(async () => {
    await jira?.stop();
  });

  it("overview / kodare-workspace: Claude Code has summarized the project; the Personal terminal; the README", async () => {
    await openFile("docs/architecture.md");
    await openFile("README.md");
    if (REAL_CLAUDE) {
      await browser.waitUntil(() => existsSync(join(E2E_TMP, "run/kodare/pty")), {
        timeout: 30_000,
        timeoutMsg: "Claude Code did not start in the upper terminal (no hook files)",
      });
      await browser.pause(6_000);
      await letClaudeTrust(A);
      await browser.waitUntil(() => claudeState()?.state === "idle", {
        timeout: 60_000,
        timeoutMsg: "Claude Code did not reach its prompt (hook state)",
      });
    }
    await askClaude("Read README.md and summarize this project in two sentences");
    await waitForAnswer("its answer");
    // `clear` first: the terminal's "[New session in /home/<user>/…]" line would show the user
    // name.
    await typeIn("personal", "clear");
    await typeIn("personal", "git log --oneline -4; git status --short");
    // Claude Code's usage note is account detail, and goes after a while. The terminal draws with
    // WebGL, so its text cannot be read here: look at the picture.
    if (REAL_CLAUDE) await browser.pause(20_000);
    await shot("overview", "kodare-workspace");
  });

  it("kodare-claude-code: Claude Code at work in the upper terminal, its widget beside", async () => {
    await showLeftTab(A, "Widgets");
    await widget("claude").waitForDisplayed({ timeout: 10_000 });
    await reveal(`${A} section.widget[aria-labelledby$='-claude-title']`, "end");
    await askClaude(
      "Read src/forecast.rs and write a unit test for its retry; show the code only, change nothing",
    );
    // Mid-turn: the spinner and the first tool call are on the screen.
    await browser.pause(1_200);
    await shot("kodare-claude-code");
    await waitForAnswer("its second answer");
  });

  it("code: a Rust file with syntax highlighting (Documents made wider from here on)", async () => {
    // Takes room from the Claude terminal for the document pictures.
    await drag(`${A} [aria-label='Resize Documents']`, -260);
    await showLeftTab(A, "Files");
    await openFile("src/forecast.rs");
    await $(`${A} .cm-content`).waitForExist({ timeout: 5_000 });
    await shot("code");
  });

  it("git-diff: the uncommitted change in the Diff mode", async () => {
    await $(`${A} .documents__modes`).$("button=Diff").click();
    await $(`${A} .documents__modes`).$("button=Diff").waitForEnabled({ timeout: 5_000 });
    await browser.pause(1_000);
    await shot("git-diff");
  });

  it("kodare-git-integration: the Git widget (staged, unstaged, a commit not pushed) beside the diff", async () => {
    await showLeftTab(A, "Widgets");
    await widget("git").waitForDisplayed({ timeout: 10_000 });
    await reveal(`${A} section.widget[aria-labelledby$='-git-title']`, "center");
    await shot("kodare-git-integration");
  });

  it("workspace: the Widgets tab with its widgets", async () => {
    await reveal(`${A} section.widget[aria-labelledby$='-claude-title']`);
    // Documents keeps the diff of the step before.
    await shot("workspace");
  });

  it("decision / kodare-decision-details: the blocking decision with its options, previews and Claude's recommendation", async () => {
    await showLeftTab(A, "Decisions");
    await $(`${A} [data-decision-row='DEC-000001']`).waitForExist({ timeout: 10_000 });
    await $(`${A} [data-decision-row='DEC-000001']`).click();
    await decisionDoc().waitForDisplayed({ timeout: 10_000 });
    const answer = decisionDoc().$("button=Answer…");
    if (await answer.isExisting()) await answer.click();
    await browser.pause(800);
    await shot("decision", "kodare-decision-details");
  });

  it("kodare-decision-history: a decision answered in Kodare, then corrected (two versions)", async () => {
    await reveal(`${A} [data-decision-row='DEC-000003']`, "center");
    await $(`${A} [data-decision-row='DEC-000003']`).click();
    await expect(decisionDoc().$(".decision__id")).toHaveText("DEC-000003", { wait: 10_000 });
    const answer = decisionDoc().$("button=Answer…");
    if (await answer.isExisting()) await answer.click();
    await question("retries").$("[role='radio'][aria-label^='Once']").click();
    await decisionDoc().$("button=Review answer…").click();
    let dialog = $("[role='alertdialog'].decision-confirm");
    await dialog.waitForDisplayed({ timeout: 5_000 });
    await dialog.$("button=Save answer").click();
    await decisionDoc().$("button=Correct answer…").waitForDisplayed({ timeout: 10_000 });
    await decisionDoc().$("button=Correct answer…").click();
    await question("retries").$("[role='radio'][aria-label^='Three']").click();
    await decisionDoc()
      .$(".decision-form__note textarea")
      .setValue("The API limits bursts: back off between the tries.");
    await decisionDoc().$("button=Review correction…").click();
    dialog = $("[role='alertdialog'].decision-confirm");
    await dialog.waitForDisplayed({ timeout: 5_000 });
    await dialog.$("button=Save answer").click();
    const versions = decisionDoc().$("ol[aria-label='Answer versions']");
    await expect(versions.$$("li.decision-ver")).toBeElementsArrayOfSize(2, { wait: 10_000 });
    await decisionDoc().$("summary=Answer history (2 versions)").click();
    await reveal(`${A} .decision__doc ol[aria-label='Answer versions']`, "end");
    await shot("kodare-decision-history");
  });

  it("kodare-decision-management: the Decision Inbox window, the blocking decision first", async () => {
    const main = await openWindow($(A).$("button=Decision Inbox"), ".inbox");
    await inboxRow("DEC-000001").waitForExist({ timeout: 10_000 });
    await inboxRow("DEC-000001").click();
    await expect($(".inbox__detail .decision__id")).toHaveText("DEC-000001", { wait: 5_000 });
    await browser.pause(800);
    await shot("kodare-decision-management");
    await closeWindow(main);
  });

  it("kodare-task-management: the Tasks window's board, tasks for Claude Code (C) and for you (U)", async () => {
    await showLeftTab(A, "Tasks");
    const main = await openWindow($(A).$("button=Tasks window"), ".board");
    await $(".board__column--blocked [data-task-card='TASK-000004']").waitForExist({
      timeout: 10_000,
    });
    await shot("kodare-task-management");
    await closeWindow(main);
  });

  it("kodare-markdown-preview: a Markdown spec in the preview (table, task list, alert, Mermaid)", async () => {
    await showLeftTab(A, "Files");
    await openFile("docs/units.md");
    await $(`${A} .mermaid svg, ${A} [class*='mermaid'] svg`)
      .waitForExist({ timeout: 10_000 })
      .catch(() => undefined);
    await browser.pause(1_500);
    await shot("kodare-markdown-preview");
  });

  it("kodare-pdf-preview: the station report in the PDF view", async () => {
    await openFile("docs/station-report.pdf");
    await $(`${A} .documents__pdf-pages canvas`).waitForExist({ timeout: 15_000 });
    await browser.pause(2_000);
    await shot("kodare-pdf-preview");
  });

  it("kodare-data-tables: the observations CSV in the Table view", async () => {
    await openFile("data/observations.csv");
    await browser.pause(1_500);
    await shot("kodare-data-tables");
  });

  it("kodare-jira-integration: the Jira tab and an issue (demo issues from a local fake, the real UI)", async function () {
    if (!JIRA) this.skip();
    jira = await startJiraDemo();
    await showLeftTab(A, "Jira");
    const issue = $(`${A} [role='tabpanel'][id$='-jira'] button[title^='AUR-12 · ']`);
    await issue.waitForExist({ timeout: 20_000 });
    await issue.click();
    await expect($(`${A} .jira-issue__title`)).toHaveText(expect.stringContaining("AUR-12"), {
      wait: 10_000,
    });
    await browser.pause(1_500);
    await shot("kodare-jira-integration");
  });

  it("kodare-multi-project: three projects in tabs; cirrus in front", async () => {
    await $(`.tab__label[title='${CIRRUS}']`).click();
    await $(`${C}:not([hidden])`).waitForExist({ timeout: 10_000 });
    await answerTrust();
    await openFile("README.md", C);
    await openFile("cirrus/importer.py", C);
    if (REAL_CLAUDE) await browser.pause(3_000);
    await letClaudeTrust(C);
    if (REAL_CLAUDE) await browser.pause(6_000);
    await typeIn("personal", "clear", C);
    await shot("kodare-multi-project");
  });

  it("appearance-light: the overview in the light theme, for the manual's Appearance section", async () => {
    await $(`.tab__label[title='${AURORA}']`).click();
    await $(`${A}:not([hidden])`).waitForExist({ timeout: 10_000 });
    setGlobal("appearance", "theme", "light");
    await browser.waitUntil(
      () =>
        browser.execute(
          () => document.documentElement.dataset.theme === "light",
        ) as Promise<boolean>,
      { timeout: 10_000, timeoutMsg: "the light theme did not arrive" },
    );
    await showLeftTab(A, "Files");
    await row("README.md").waitForDisplayed({ timeout: 10_000 });
    // It may have been a preview tab that a later file replaced.
    if (!(await docTab("README.md").isExisting())) await openFile("README.md");
    await docTab("README.md").click();
    // Mermaid and the terminals redraw after the switch.
    await browser.pause(1_000);
    await shot("appearance-light");
  });
});
