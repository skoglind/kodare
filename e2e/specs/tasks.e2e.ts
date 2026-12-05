// T-TASK-d end-to-end coverage: the Tasks tab and the Tasks widget against task files in beta's AI workspace
// (`workspace/tasks/`), written here as Claude Code's `kodare-task` would leave them (tasks-cli.e2e.ts runs the real
// command, T-TASK-g).
//
// - The tab appears after Workspace once `tasks/` exists, with the In Progress badge, the five groups and Done folded.
// - Alt+Down reorders Todo at once and writes only `backlog.yaml`; the context menu changes a status in the file.
// - Quick-add creates a task file at the bottom of the backlog.
// - A file changed outside Kodare (Claude moving a task) shows in the tab within 2 s.
// - The widget in the Workspace tab lists In Progress, Blocked, In Review and the next of the backlog.
// - T-TASK-e: a row opens the task document (title saved, a comment logged, a status set, live, Esc back to the row);
//   the Tasks window shows the board, follows a change made outside Kodare, moves a card with Alt+Right and opens a
//   card's task beside the board in the window (TASK-000053), or its document in the main window.
// - T-TASK-g: closing a task document with unsaved edits asks Save / Discard / Cancel, like a dirty file.
// - Settings › Project turns the widget and the tab off and on again, each on its own (TASK-000051).
//
// The app starts with alpha and beta (wdio.conf.ts), on a fresh temporary folder per spec.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectSaved, keysClosingWindow, openContextMenu, clickElement } from "../helpers";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const DIR = join(BETA, "workspace", "tasks");
const SHOTS = process.env.E2E_SHOTS;

/** A task file as `kodare-task` writes it. */
function task(
  id: string,
  title: string,
  status: string,
  extra: { reason?: string; labels?: string[]; assignee?: string } = {},
) {
  const blocked = status === "blocked";
  writeFileSync(
    join(DIR, `${id}.md`),
    `---
schema_version: 1
id: ${id}
title: ${title}
status: ${status}
created_at: 2026-11-30T09:00:00+01:00
updated_at: 2026-11-30T09:00:00+01:00
created_by: claude
assignee: ${extra.assignee ?? "claude"}
labels: [${(extra.labels ?? []).join(", ")}]
blocked_reason: ${blocked ? (extra.reason ?? "waiting") : "null"}
${blocked ? "blocked_from: todo\n" : ""}refs: []
---

## Description

${title}.

## Done when

- [ ] Done.

## Log

- 2026-11-30 09:00 claude: created.
`,
  );
}

const statusOf = (id: string) =>
  /^status: (\S+)/m.exec(readFileSync(join(DIR, `${id}.md`), "utf8"))?.[1];

const leftTab = (name: string) =>
  $(`${B} [role='tablist'][aria-label='Explorer'] [role='tab'][id$='-${name}']`);
const tabPanel = () => $(`${B} [role='tabpanel'][id$='-tasks']`);
const tabRow = (id: string) => tabPanel().$(`[data-task-row='${id}']`);
const widget = () => $(`${B} section.widget[aria-labelledby$='-tasks-title']`);
const badge = () => leftTab("tasks").$("[data-testid='tasks-badge']");

/** The Todo group's task IDs, top first. */
async function todoOrder(): Promise<string[]> {
  const rows = await tabPanel().$$(".tasks__group--todo [data-task-row]");
  const ids: string[] = [];
  for (const r of rows) ids.push(String(await r.getAttribute("data-task-row")));
  return ids;
}

async function shot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await browser.saveScreenshot(join(SHOTS, `tasks-${name}.png`));
}

describe("T-TASK-d Tasks tab and widget", () => {
  before(async () => {
    await $(`.tab__label[title='${BETA}']`).click();
    // No tasks/ yet: no Tasks tab.
    await expect(leftTab("workspace")).toBeDisplayed({ wait: 10_000 });
    await expect(leftTab("tasks")).not.toExist();
    mkdirSync(DIR, { recursive: true });
    task("TASK-000001", "Wire the tab", "in_progress", { labels: ["ui"] });
    task("TASK-000002", "First in the backlog", "todo", { labels: ["bug"] });
    task("TASK-000003", "Second in the backlog", "todo", { assignee: "user" });
    task("TASK-000004", "Third in the backlog", "todo");
    task("TASK-000005", "Needs a key", "blocked", { reason: "waiting for the API key" });
    task("TASK-000006", "Shipped", "done");
    writeFileSync(
      join(DIR, "backlog.yaml"),
      "order: [TASK-000001, TASK-000002, TASK-000003, TASK-000004, TASK-000005]\n",
    );
  });

  afterEach(async function () {
    if (SHOTS && this.currentTest?.state === "failed")
      await browser.saveScreenshot(join(SHOTS, "tasks-failed.png")).catch(() => undefined);
  });

  it("the Tasks tab appears after Workspace with the In Progress badge; five groups, Done folded", async () => {
    await expect(leftTab("tasks")).toBeDisplayed({ wait: 10_000 });
    await expect(badge()).toHaveText("1", { wait: 5_000 });
    await leftTab("tasks").click();
    await expect(tabRow("TASK-000001")).toBeDisplayed({ wait: 5_000 });
    expect(await todoOrder()).toEqual(["TASK-000002", "TASK-000003", "TASK-000004"]);
    await expect(tabPanel().$(".tasks__group--blocked")).toHaveText(
      expect.stringContaining("Blocked: waiting for the API key"),
    );
    await expect(tabRow("TASK-000006")).not.toBeDisplayed();
    await tabPanel().$("button.tasks__fold[aria-controls$='-done-list']").click();
    await expect(tabRow("TASK-000006")).toBeDisplayed();
    await shot("tab");
  });

  it("Alt+Down moves a todo task at once and writes only backlog.yaml", async () => {
    const before = readFileSync(join(DIR, "TASK-000002.md"), "utf8");
    await browser.execute(
      (el) => (el as unknown as HTMLElement).focus(),
      await tabRow("TASK-000002"),
    );
    await browser.keys(["Alt", "ArrowDown"]);
    await browser.waitUntil(
      async () => (await todoOrder()).join() === "TASK-000003,TASK-000002,TASK-000004",
      { timeout: 2_000, timeoutMsg: "the order did not change at once" },
    );
    await expect(tabRow("TASK-000002")).toBeFocused();
    await browser.waitUntil(
      () => {
        const order = readFileSync(join(DIR, "backlog.yaml"), "utf8");
        return order.indexOf("TASK-000003") < order.indexOf("TASK-000002");
      },
      { timeout: 5_000, timeoutMsg: "backlog.yaml was not written" },
    );
    expect(readFileSync(join(DIR, "TASK-000002.md"), "utf8")).toBe(before);
  });

  it("the context menu sets a status in the task's file", async () => {
    // With the keyboard (Shift+F10): a right click would make WebKitWebDriver drop Shift from later typing (helpers).
    await openContextMenu(tabRow("TASK-000001"));
    await $("[role='menu']").$("[role='menuitem']=Set to In Review").click();
    await browser.waitUntil(() => statusOf("TASK-000001") === "in_review", {
      timeout: 5_000,
      timeoutMsg: "TASK-000001 is not in review",
    });
    await expect(tabPanel().$(".tasks__group--in-review [data-task-row='TASK-000001']")).toExist({
      wait: 5_000,
    });
    await expect(badge()).not.toExist({ wait: 5_000 });
  });

  it("quick-add creates a todo task at the bottom of the backlog", async () => {
    const input = tabPanel().$("input[aria-label='New task title']");
    await input.setValue("Added from the tab");
    await browser.keys("Enter");
    const created = () =>
      readdirSync(DIR).find(
        (f) =>
          f.endsWith(".md") &&
          f.startsWith("TASK-") &&
          readFileSync(join(DIR, f), "utf8").includes("title: Added from the tab"),
      );
    await browser.waitUntil(() => created() !== undefined, {
      timeout: 5_000,
      timeoutMsg: "no task file was created",
    });
    const id = created()!.slice(0, -".md".length);
    // At the bottom of Todo. The title is checked by its text content: the narrow tab ellipsises it, and WebDriver's
    // visible text leaves an ellipsised span out.
    await browser.waitUntil(async () => (await todoOrder()).at(-1) === id, {
      timeout: 5_000,
      timeoutMsg: `${id} is not at the bottom of Todo`,
    });
    expect(await tabRow(id).$(".tasks__title").getProperty("textContent")).toBe(
      "Added from the tab",
    );
    await expect(input).toHaveValue("");
  });

  it("a change made outside Kodare shows within 2 s", async () => {
    task("TASK-000004", "Third in the backlog", "in_progress");
    await expect(tabPanel().$(".tasks__group--in-progress [data-task-row='TASK-000004']")).toExist({
      wait: 2_500,
    });
    await expect(badge()).toHaveText("1", { wait: 2_500 });
  });

  it("the widget in the Workspace tab lists In Progress, Blocked, In Review and the next in the backlog", async () => {
    await leftTab("workspace").click();
    await expect(widget()).toBeDisplayed({ wait: 5_000 });
    const rows = await widget().$$("[data-task-row]");
    const ids: string[] = [];
    for (const r of rows) ids.push(String(await r.getAttribute("data-task-row")));
    expect(ids.slice(0, 3)).toEqual(["TASK-000004", "TASK-000005", "TASK-000001"]);
    expect(ids).toContain("TASK-000003");
    expect(ids).not.toContain("TASK-000006");
    await shot("widget");
  });

  // ---- T-TASK-e: the task document ----

  it("a row opens the task document; a saved title and a comment reach the file; Esc returns to the row", async () => {
    await leftTab("tasks").click();
    await tabRow("TASK-000003").click();
    const doc = $(`${B} .task-doc[aria-label='Task TASK-000003']`);
    await expect(doc).toBeDisplayed({ wait: 5_000 });
    await expect(
      $(`${B} .documents__tab-label[aria-label^='TASK-000003 · Second in the backlog']`),
    ).toExist({
      wait: 5_000,
    });
    const title = doc.$("input.task-doc__title");
    await expect(title).toHaveValue("Second in the backlog");
    await title.setValue("Second, renamed in Kodare");
    await browser.keys(["Control", "s"]);
    await browser.waitUntil(
      () =>
        readFileSync(join(DIR, "TASK-000003.md"), "utf8").includes(
          "title: Second, renamed in Kodare",
        ),
      { timeout: 5_000, timeoutMsg: "the title was not saved" },
    );
    await doc.$("textarea[placeholder^='Add a line to the log']").setValue("checked by hand");
    await browser.keys(["Control", "Enter"]);
    await browser.waitUntil(
      () => /user: checked by hand/.test(readFileSync(join(DIR, "TASK-000003.md"), "utf8")),
      { timeout: 5_000, timeoutMsg: "the comment was not logged" },
    );
    await expect(doc.$(".task-doc__log")).toHaveText(expect.stringContaining("checked by hand"), {
      wait: 5_000,
    });
    await shot("document");
    await browser.execute((el) => (el as unknown as HTMLElement).focus(), await doc);
    await browser.keys("Escape");
    await expect(tabRow("TASK-000003")).toBeFocused({ wait: 2_000 });
  });

  it("the task document follows a change made outside Kodare and sets a status by hand", async () => {
    await tabRow("TASK-000002").click();
    const doc = $(`${B} .task-doc[aria-label='Task TASK-000002']`);
    await expect(doc).toBeDisplayed({ wait: 5_000 });
    task("TASK-000002", "First in the backlog", "in_progress", { labels: ["bug"] });
    await expect(doc.$("select.task-doc__status")).toHaveValue("in_progress", { wait: 2_500 });
    await doc.$("select.task-doc__status").selectByAttribute("value", "in_review");
    await browser.waitUntil(() => statusOf("TASK-000002") === "in_review", {
      timeout: 5_000,
      timeoutMsg: "TASK-000002 is not in review",
    });
  });

  // ---- T-TASK-g: unsaved task edits are asked about on close ----

  it("closing a task document with unsaved edits asks; Cancel keeps them, Discard drops them", async () => {
    const before = readFileSync(join(DIR, "TASK-000002.md"), "utf8");
    const doc = $(`${B} .task-doc[aria-label='Task TASK-000002']`);
    await expect(doc).toBeDisplayed({ wait: 5_000 });
    await doc.$("input.task-doc__title").setValue("Not saved yet");
    const close = $(`${B} button.documents__close[aria-label^='Close TASK-000002']`);
    await close.click();
    const question = $("[role='alertdialog']");
    await expect(question).toHaveText(expect.stringContaining("Save the changes to TASK-000002"), {
      wait: 5_000,
    });
    await question.$("button=Cancel").click();
    await expect(doc.$("input.task-doc__title")).toHaveValue("Not saved yet");
    await close.click();
    await $("[role='alertdialog']").$("button=Discard").click();
    await expect(doc).not.toExist({ wait: 5_000 });
    expect(readFileSync(join(DIR, "TASK-000002.md"), "utf8")).toBe(before);
    // Opened again, the task shows the file's title: the edit is gone.
    await tabRow("TASK-000002").click();
    await expect(
      $(`${B} .task-doc[aria-label='Task TASK-000002']`).$("input.task-doc__title"),
    ).toHaveValue("First in the backlog", { wait: 5_000 });
  });

  // ---- T-TASK-e: the Tasks window ----

  it("the Tasks window shows beta's board, live; a card opens its task beside the board, or in the main window", async () => {
    const main = await browser.getWindowHandle();
    await tabPanel().$("button=Open Tasks window").click();
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 2, {
      timeout: 10_000,
      timeoutMsg: "the Tasks window did not open",
    });
    const board = (await browser.getWindowHandles()).find((h) => h !== main)!;
    await browser.switchToWindow(board);
    await $(".board").waitForExist({ timeout: 10_000 });
    await expect($(".inbox__select")).toHaveText(expect.stringContaining("beta"), { wait: 5_000 });
    const card = (id: string) => $(`[data-task-card='${id}']`);
    await expect($(".board__column--in-review").$("[data-task-card='TASK-000002']")).toExist({
      wait: 5_000,
    });
    await shot("window");
    // Claude moves a task: the card follows within 2 s.
    task("TASK-000005", "Needs a key", "todo");
    await expect($(".board__column--todo").$("[data-task-card='TASK-000005']")).toExist({
      wait: 2_500,
    });
    // Alt+Right moves a card to the next column's status.
    await browser.execute(
      (el) => (el as unknown as HTMLElement).focus(),
      await card("TASK-000005"),
    );
    await browser.keys(["Alt", "ArrowRight"]);
    await browser.waitUntil(() => statusOf("TASK-000005") === "in_progress", {
      timeout: 5_000,
      timeoutMsg: "TASK-000005 did not move to In Progress",
    });
    // The title says Kodare, not the project folder (TASK-000053).
    expect(await browser.getTitle()).toBe("Tasks — Kodare");
    // A card opens its task in this window, beside the board (TASK-000053); Esc closes it, the focus back on the card.
    await card("TASK-000005").click();
    const pane = $(".tasks-window__task");
    await expect(pane.$(".task-doc[aria-label='Task TASK-000005']")).toBeDisplayed({ wait: 5_000 });
    await expect($(".board")).toBeDisplayed();
    // A comment from the window's pane is written (the window may change a task's text now).
    await pane
      .$("textarea[placeholder^='Add a line to the log']")
      .setValue("from the Tasks window");
    await browser.keys(["Control", "Enter"]);
    await browser.waitUntil(
      () => /user: from the Tasks window/.test(readFileSync(join(DIR, "TASK-000005.md"), "utf8")),
      { timeout: 5_000, timeoutMsg: "the comment from the Tasks window was not logged" },
    );
    await browser.keys(["Escape"]);
    await expect(pane).not.toExist({ wait: 3_000 });
    // "Open in main window" opens it there as a Documents tab.
    await card("TASK-000005").click();
    await pane.$("button=Open in main window").click();
    await browser.switchToWindow(main);
    await expect($(`${B} .task-doc[aria-label='Task TASK-000005']`)).toBeDisplayed({
      wait: 5_000,
    });
    await browser.switchToWindow(board);
    await keysClosingWindow(["Control", "w"]);
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, {
      timeout: 10_000,
      timeoutMsg: "the Tasks window did not close",
    });
    await browser.switchToWindow(main);
  });

  it("the Tasks widget (⋯ › Remove, + Add widget) and the Tasks tab (the row's ⌄) turn off and on, each on its own (TASK-000051, TASK-000109)", async () => {
    const tabsMenuItem = async (label: string) => {
      await $(`${B} button.panel__tabs-more`).click();
      await $("[role='menu'][aria-label='Tabs']").$(`button*=${label}`).click();
    };
    // The widget off: the tab stays.
    await leftTab("workspace").click();
    await clickElement(widget().$("button[aria-label='Tasks options']"));
    await $("[role='menu'][aria-label='Tasks options']").$("button*=Remove from Workspace").click();
    await expect(widget()).not.toExist({ wait: 5_000 });
    await expect(leftTab("tasks")).toExist();
    // The tab off as well.
    await tabsMenuItem("Tasks");
    await expect(leftTab("tasks")).not.toExist({ wait: 5_000 });
    // The tab on alone (selected, so in the row), then the widget.
    await tabsMenuItem("Tasks");
    await expect(leftTab("tasks")).toBeDisplayed({ wait: 5_000 });
    await expect(leftTab("tasks")).toHaveAttribute("aria-selected", "true");
    await leftTab("workspace").click();
    await expect(widget()).not.toExist();
    await clickElement($(`${B} button.widgets__add`));
    await $("[role='menu'][aria-label='Add widget']").$("button*=Tasks in progress").click();
    await expect(widget()).toBeDisplayed({ wait: 5_000 });
    expect(existsSync(DIR)).toBe(true);
  });
});
