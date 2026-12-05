// The website and manual screenshots (T-PUB-09, DEC-000011, TASK-000133), taken from a real Kodare build
// (e2e/shots.conf.ts): PNG masters in $SHOTS_OUT, all in the dark theme but the last; build/site-screenshots.sh converts
// them.
//
// - The manual's and the README's: overview, code, git-diff, workspace, decision and last appearance-light (the
//   overview in the light theme, for the manual only: DEC-000017 `site_shots`).
// - The website's subjects (the brief's names, TASK-000133): kodare-workspace, kodare-git-integration,
//   kodare-decision-details, kodare-decision-history, kodare-decision-management (the Decision Inbox window),
//   kodare-task-management (the Tasks window's board), kodare-claude-code, kodare-markdown-preview, kodare-pdf-preview,
//   kodare-data-tables, kodare-multi-project and kodare-jira-integration (only with SHOTS_JIRA=1: the Jira data is
//   demo data served to the real UI by a local fake, e2e/shots/jiraDemo.ts).
//
// Claude Code is the real one, logged in with the user's account; it gets two short questions about the demo project.
// The run follows Claude Code through Kodare's own hook state file, not fixed waits. The tasks and decisions come from
// e2e/shots/demo.ts (made with the app's own CLIs); one decision is answered and corrected here, in the UI.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { doubleClick, drag, keysClosingWindow, showLeftTab } from "../helpers";
import { E2E_TMP } from "../paths";
import { startJiraDemo, stopJiraDemo } from "./jiraDemo";

const OUT = process.env.SHOTS_OUT ?? join(E2E_TMP, "shots");
const JIRA = process.env.SHOTS_JIRA === "1";
const AURORA = join(homedir(), "projects/aurora");
const CIRRUS = join(homedir(), "projects/cirrus");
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
/** A decision's row in the Inbox window's list (its title starts with the ID). */
const inboxRow = (id: string) =>
  $(
    `//section[contains(@class,'inbox__list')]//button[contains(@class,'decision-row')][.//span[contains(@class,'decision-row__title')][starts-with(normalize-space(.), '${id}')]]`,
  );

/** The newest hook state of the project's Claude terminal (Kodare writes it under its runtime folder). */
function claudeState(): { state: string; event: string } | undefined {
  const dir = join(E2E_TMP, "run/kodare/pty");
  if (!existsSync(dir)) return undefined;
  // The newest file with a session: aurora's is the only one with a running session until the last shots.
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

/** Scrolls `selector` into view (in the page: WebDriver's own scrolling refuses elements in a scrolled panel). */
async function reveal(selector: string, block: "start" | "center" | "end" = "start") {
  await browser.execute(
    (sel: string, b: ScrollLogicalPosition) =>
      document.querySelector(sel)?.scrollIntoView({ block: b }),
    selector,
    block,
  );
  await browser.pause(500);
}

/** Saves the window as `<name>.png`, and the same picture under each of `also`. */
async function shot(name: string, ...also: string[]) {
  mkdirSync(OUT, { recursive: true });
  // Notices (decision, reload) would cover part of the window.
  for (const d of await $$(".notice__dismiss")) await d.click().catch(() => undefined);
  await browser.pause(800);
  await browser.saveScreenshot(join(OUT, `${name}.png`));
  for (const n of also) copyFileSync(join(OUT, `${name}.png`), join(OUT, `${n}.png`));
}

/** Types like a person: Claude Code's prompt drops keys that arrive all at once. */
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
 * Waits until Claude Code has answered. It runs in its default permission mode (shots.conf.ts): a read-only command
 * it wants to run for the question is allowed once ("1. Yes", the preselected answer), as a person would.
 */
async function waitForAnswer(what: string) {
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

/** Opens a file with Quick open (Ctrl+P), as a person can: the path typed, the first match chosen. */
async function quickOpen(path: string, project: string) {
  await browser.keys(["Control", "p"]);
  const field = $("input[aria-label='Go to file']");
  await field.waitForDisplayed({ timeout: 5_000 });
  await field.setValue(path);
  await $("[role='listbox'][aria-label='Files'] [role='option']").waitForExist({ timeout: 5_000 });
  await browser.pause(300);
  await browser.keys("Enter");
  await docTab(path, project).waitForExist({ timeout: 5_000 });
}

async function openFile(path: string, project = A) {
  // After a second window was open, or with the PDF view in front, a click on a row sometimes only focused it (seen in
  // these runs): pressed buttons are released first, and a row that did not react gets a double click (a click the
  // tree swallowed and one it took toggle a folder once; a file's double click keeps its tab). A folder that still
  // does not open (with the user's inotify instances nearly used up, a folder's listing failed) leaves it to Quick open.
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
  // As above.
  await doubleClick(row(path, project));
  await docTab(path, project).waitForExist({ timeout: 5_000 });
}

/** Opens a second window from `button`, sizes it like the main one and switches to it; returns the main handle. */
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

/** Closes the current secondary window and goes back to `main`. */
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

  before(async () => {
    await $(`.tab__label[title='${AURORA}']`).click();
    await $(`${A}:not([hidden])`).waitForExist({ timeout: 10_000 });
    await row("README.md").waitForExist({ timeout: 10_000 });
    // Kodare's own trust question would cover the top of the window: the demo project needs no trust. Since 26.4.0881
    // it is in the notice strip above the projects (before: a card in the project), so it is looked for anywhere.
    const notNow = $("button=Not now");
    if (await notNow.isExisting()) {
      await notNow.click();
      await notNow.waitForExist({ reverse: true, timeout: 5_000 });
    }
  });

  after(async () => {
    await stopJiraDemo();
  });

  it("overview / kodare-workspace: Claude Code has summarized the project; the Personal terminal; the README", async () => {
    await openFile("docs/architecture.md");
    await openFile("README.md");
    // Claude Code asks once whether to trust the (new) folder: the default answer is yes.
    await browser.waitUntil(() => existsSync(join(E2E_TMP, "run/kodare/pty")), {
      timeout: 30_000,
      timeoutMsg: "Claude Code did not start in the upper terminal (no hook files)",
    });
    await browser.pause(6_000);
    await terminal("claude").click();
    // "No, exit" is the default answer: Down to "Yes, I trust this folder", then Enter.
    await browser.keys("ArrowDown");
    await browser.pause(300);
    await browser.keys("Enter");
    await browser.waitUntil(() => claudeState()?.state === "idle", {
      timeout: 60_000,
      timeoutMsg: "Claude Code did not reach its prompt (hook state)",
    });
    await typeIn("claude", "Read README.md and summarize this project in two sentences");
    await browser.waitUntil(() => ["busy", "asking"].includes(claudeState()?.state ?? ""), {
      timeout: 30_000,
    });
    await waitForAnswer("its answer");
    // `clear` first: the terminal's "[New session in /home/<user>/…]" line would show the user name.
    await typeIn("personal", "clear");
    await typeIn("personal", "git log --oneline -4; git status --short");
    // Claude Code's usage note ("You've used N% of your weekly limit · resets <date> (<time zone>)") is account
    // detail beyond the model and plan. It goes after a while (gone by the next shot in 26.4.0881's run); the
    // terminal draws with WebGL, so its text cannot be read here: wait, and look at the picture (as for every one).
    await browser.pause(20_000);
    await shot("overview", "kodare-workspace");
  });

  it("kodare-claude-code: Claude Code at work in the upper terminal, its widget beside", async () => {
    await showLeftTab(A, "Workspace");
    await widget("claude").waitForDisplayed({ timeout: 10_000 });
    await reveal(`${A} section.widget[aria-labelledby$='-claude-title']`, "end");
    await typeIn(
      "claude",
      "Read src/forecast.rs and write a unit test for its retry; show the code only, change nothing",
    );
    await browser.waitUntil(() => ["busy", "asking"].includes(claudeState()?.state ?? ""), {
      timeout: 30_000,
    });
    // Mid-turn: the spinner and the first tool call are on the screen.
    await browser.pause(1_200);
    await shot("kodare-claude-code");
    await waitForAnswer("its second answer");
  });

  it("code: a Rust file with syntax highlighting (Documents made wider from here on)", async () => {
    // The Documents panel takes room from the Claude terminal for the document pictures.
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
    await showLeftTab(A, "Workspace");
    await widget("git").waitForDisplayed({ timeout: 10_000 });
    await reveal(`${A} section.widget[aria-labelledby$='-git-title']`, "center");
    await shot("kodare-git-integration");
  });

  it("workspace: the Workspace tab with its widgets", async () => {
    await widget("decisions").waitForDisplayed({ timeout: 10_000 });
    await $(`${A} [data-decision-row='DEC-000001']`).waitForExist({ timeout: 10_000 });
    await reveal(`${A} section.widget[aria-labelledby$='-decisions-title']`);
    // Documents keeps the diff of the step before: the Files tree is hidden behind the Workspace tab.
    await shot("workspace");
  });

  it("decision / kodare-decision-details: the blocking decision with its options, previews and Claude's recommendation", async () => {
    await $(`${A} [data-decision-row='DEC-000001']`).click();
    await decisionDoc().waitForDisplayed({ timeout: 10_000 });
    const answer = decisionDoc().$("button=Answer…");
    if (await answer.isExisting()) await answer.click();
    await browser.pause(800);
    await shot("decision", "kodare-decision-details");
  });

  it("kodare-decision-history: a decision answered in Kodare, then corrected (two versions)", async () => {
    await showLeftTab(A, "Workspace");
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
    await reveal(`${A} .decision__doc ol[aria-label='Answer versions']`, "end");
    await shot("kodare-decision-history");
  });

  it("kodare-decision-management: the Decision Inbox window, the blocking decision first", async () => {
    await showLeftTab(A, "Workspace");
    await reveal(`${A} section.widget[aria-labelledby$='-decisions-title']`);
    const main = await openWindow(widget("decisions").$("button=Open Inbox window"), ".inbox");
    await inboxRow("DEC-000001").waitForExist({ timeout: 10_000 });
    await inboxRow("DEC-000001").click();
    await expect($(".inbox__detail .decision__id")).toHaveText("DEC-000001", { wait: 5_000 });
    await browser.pause(800);
    await shot("kodare-decision-management");
    await closeWindow(main);
  });

  it("kodare-task-management: the Tasks window's board, tasks for Claude Code (C) and for you (U)", async () => {
    await showLeftTab(A, "Workspace");
    await reveal(`${A} section.widget[aria-labelledby$='-tasks-title']`);
    const main = await openWindow(widget("tasks").$("button=Open Tasks window"), ".board");
    await $(".board__column--blocked [data-task-card='TASK-000004']").waitForExist({
      timeout: 10_000,
    });
    await shot("kodare-task-management");
    await closeWindow(main);
  });

  it("kodare-markdown-preview: a Markdown spec in the editable preview (table, task list, alert, Mermaid)", async () => {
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
    await startJiraDemo();
    await showLeftTab(A, "Jira");
    const issue = $(`${A} section.widget[aria-labelledby$='-jira-title'] button[title^='AUR-12:']`);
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
    // Kodare's own questions for a folder it has not seen (set it up, trust it) would cover the top: not now.
    for (const label of ["Later", "Not now"]) {
      const button = $(`button=${label}`);
      if (await button.isExisting()) {
        await button.click();
        await button.waitForExist({ reverse: true, timeout: 5_000 }).catch(() => undefined);
      }
    }
    await openFile("README.md", C);
    await openFile("cirrus/importer.py", C);
    // Claude Code's trust question in cirrus, if it asks (a folder it has not seen): "Yes, I trust this folder".
    // Nothing is sent: at an empty prompt instead, Down and Enter do nothing.
    await browser.pause(3_000);
    await terminal("claude", C).click();
    await browser.keys("ArrowDown");
    await browser.pause(300);
    await browser.keys("Enter");
    await browser.pause(6_000);
    await typeIn("personal", "clear", C);
    await shot("kodare-multi-project");
  });

  it("appearance-light: the overview in the light theme, for the manual's Appearance section", async function () {
    // DEC-000017 `site_shots`: the site stays dark; the manual shows one light picture. A release from before the theme
    // setting (26.4.0373 and older) puts no `data-theme` on <html>: no picture, and build/site-screenshots.sh is told.
    if (!(await browser.execute(() => !!document.documentElement.dataset.theme))) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(join(OUT, "no-theme-setting"), "");
      this.skip();
    }
    // Light chosen in Settings › Global › Theme (the settings file's watch is not needed: it failed on a machine whose
    // inotify instances were nearly used up), else written to the settings file as by hand (an older release); then
    // back to aurora's Files tab and the README.
    await $(`.tab__label[title='${AURORA}']`).click();
    await $(`${A}:not([hidden])`).waitForExist({ timeout: 10_000 });
    const rightTab = (name: string) =>
      $(A).$("[role='tablist'][aria-label='Right panel']").$(`button=${name}`);
    const select = $(`${A} .settings select[aria-label='Theme']`);
    if (await rightTab("Settings").isExisting()) {
      await rightTab("Settings").click();
      const global = $(`${A} .settings [role='tablist'][aria-label='Settings']`).$("button=Global");
      if (await global.isExisting()) await global.click();
    }
    if (await select.isExisting()) {
      await select.selectByVisibleText("Light");
      await rightTab("Documents").click();
    } else {
      const file = join(E2E_TMP, "config/kodare/settings.json");
      const settings = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      writeFileSync(file, JSON.stringify({ ...settings, appearance: { theme: "light" } }));
    }
    await browser.waitUntil(
      () =>
        browser.execute(
          () => document.documentElement.dataset.theme === "light",
        ) as Promise<boolean>,
      { timeout: 10_000, timeoutMsg: "the light theme did not arrive" },
    );
    await showLeftTab(A, "Files");
    await row("README.md").waitForDisplayed({ timeout: 10_000 });
    // The README may have been a preview tab that a later file replaced (26.4.0881): opened again then.
    if (!(await docTab("README.md").isExisting())) await openFile("README.md");
    await docTab("README.md").click();
    // Mermaid and the terminals redraw after the switch.
    await browser.pause(1_000);
    await shot("appearance-light");
  });
});
