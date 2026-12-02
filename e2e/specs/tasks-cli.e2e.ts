// T-TASK-g end-to-end coverage: the Tasks tab, the task document and the Tasks window against tasks Claude Code's side
// creates and moves with the real `kodare-task` of the same build (wdio.conf.ts builds it beside the app), run from
// outside the app as Claude Code runs it in a terminal, in beta's AI workspace (`workspace/`, inside the project;
// KODARE_AIWS names it, the current folder is beta's root). tasks.e2e.ts covers the same views against files written
// by hand.
//
// - `kodare-task new` makes the first task (and the folder): the Tasks tab appears and lists it; `new --top` goes to
//   the top of the backlog, in the tab as in `kodare-task next`.
// - CLI → tab live (spec T-TASK-00): `start`, `review --summary`, `block --reason`, `unblock` and `done` show in the
//   tab (and its badge) within 2 s; an open task document follows (its status, the summary in its log); one task in
//   progress per agent: a second `start` is refused and changes nothing.
// - Reorder in the tab → `backlog.yaml` only, and `kodare-task next` takes the user's new top.
// - A status set in Kodare is written to the file (logged as `user`), as `kodare-task show` reads it.
// - The Tasks window's board follows a CLI change within 2 s.
// - TASK-000050: `kodare-task archive` moves a done task to Archived (its document read-only); `delete` is refused for
//   Claude, the tab's Delete… asks and removes it, and its ID is not used again.
//
// The app starts with alpha and beta (wdio.conf.ts), on a fresh temporary folder per spec.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { keysClosingWindow, openContextMenu } from "../helpers";
import { E2E_PROJECTS, E2E_TASK_CLI, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const AIWS = join(BETA, "workspace");
const DIR = join(AIWS, "tasks");
const SHOTS = process.env.E2E_SHOTS;
/** The bound for a change Claude makes through the command to show (the watcher's 2 s, and a little). */
const LIVE = 2_500;

/** Runs the task CLI as Claude Code would: in beta's root, KODARE_AIWS set, Kodare's config folder. */
function cli(args: string[], input?: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: join(E2E_TMP, "home"),
    XDG_CONFIG_HOME: join(E2E_TMP, "config"),
    XDG_DATA_HOME: join(E2E_TMP, "data"),
    XDG_STATE_HOME: join(E2E_TMP, "state"),
    KODARE_AIWS: AIWS,
  };
  // A run started from a Kodare terminal must not point the command at that project.
  delete env.KODARE_PROJECT;
  delete env.DBUS_SESSION_BUS_ADDRESS;
  const res = spawnSync(E2E_TASK_CLI, args, { cwd: BETA, env, input, encoding: "utf8" });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

/** Runs a command that must succeed; its standard output. */
function ok(args: string[], input?: string): string {
  const res = cli(args, input);
  if (res.status !== 0)
    throw new Error(
      `kodare-task ${args.join(" ")}: exit ${res.status}: ${res.stderr}${res.stdout}`,
    );
  return res.stdout;
}

/** Creates a task from a draft on standard input (`kodare-task new -`); its ID. */
function create(title: string, top = false): string {
  const draft = [
    "---",
    `title: ${title}`,
    "labels: [e2e]",
    "---",
    "",
    "## Description",
    "",
    `${title}.`,
    "",
    "## Done when",
    "",
    "- [ ] Seen in Kodare.",
    "",
  ].join("\n");
  const out = ok(["new", "-", ...(top ? ["--top"] : [])], draft);
  const id = /TASK-\d{6}/.exec(out)?.[0];
  if (!id) throw new Error(`no task ID in: ${out}`);
  return id;
}

const fileOf = (id: string) => readFileSync(join(DIR, `${id}.md`), "utf8");
const statusOf = (id: string) => /^status: (\S+)/m.exec(fileOf(id))?.[1];

const leftTab = (name: string) =>
  $(`${B} [role='tablist'][aria-label='Explorer'] [role='tab'][id$='-${name}']`);
const tabPanel = () => $(`${B} [role='tabpanel'][id$='-tasks']`);
const tabRow = (id: string) => tabPanel().$(`[data-task-row='${id}']`);
/** A task's row in one of the tab's groups (todo, in-progress, in-review, blocked, done). */
const inGroup = (group: string, id: string) =>
  tabPanel().$(`.tasks__group--${group} [data-task-row='${id}']`);
const badge = () => leftTab("tasks").$("[data-testid='tasks-badge']");
const taskDoc = (id: string) => $(`${B} .task-doc[aria-label='Task ${id}']`);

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
  await browser.saveScreenshot(join(SHOTS, `tasks-cli-${name}.png`));
}

describe("T-TASK-g kodare-task drives the Tasks tab live", () => {
  // In creation order: a, b and c at the bottom of the backlog, then d at the top (`new --top`).
  let a = "";
  let b = "";
  let c = "";
  let d = "";

  before(async () => {
    await $(`.tab__label[title='${BETA}']`).click();
    await expect(leftTab("workspace")).toBeDisplayed({ wait: 10_000 });
    // No tasks/ yet: no Tasks tab, and the command says so.
    await expect(leftTab("tasks")).not.toExist();
    expect(existsSync(DIR)).toBe(false);
    expect(ok(["list"])).toContain("no tasks yet");
  });

  afterEach(async function () {
    if (SHOTS && this.currentTest?.state === "failed")
      await browser.saveScreenshot(join(SHOTS, "tasks-cli-failed.png")).catch(() => undefined);
  });

  it("kodare-task new makes the first task: the Tasks tab appears and lists it", async () => {
    a = create("First from the command");
    expect(statusOf(a)).toBe("todo");
    // The new folder is found by the AI workspace's watch (slower than a change inside the folder).
    await expect(leftTab("tasks")).toBeDisplayed({ wait: 10_000 });
    await leftTab("tasks").click();
    await expect(inGroup("todo", a)).toExist({ wait: LIVE });
  });

  it("new adds at the bottom, new --top at the top: the tab and kodare-task next agree", async () => {
    b = create("Second from the command");
    c = create("Third from the command");
    d = create("Urgent from the command", true);
    await browser.waitUntil(async () => (await todoOrder()).join() === [d, a, b, c].join(), {
      timeout: LIVE,
      timeoutMsg: "the tab does not show the backlog in the command's order",
    });
    expect(ok(["next"]).startsWith(d)).toBe(true);
    await shot("backlog");
  });

  it("start shows In Progress and the badge within 2 s, also in the open task document", async () => {
    await tabRow(a).click();
    await expect(taskDoc(a)).toBeDisplayed({ wait: 5_000 });
    await expect(taskDoc(a).$("select.task-doc__status")).toHaveValue("todo");
    ok(["start", a]);
    await expect(inGroup("in-progress", a)).toExist({ wait: LIVE });
    await expect(badge()).toHaveText("1", { wait: LIVE });
    await expect(taskDoc(a).$("select.task-doc__status")).toHaveValue("in_progress", {
      wait: LIVE,
    });
  });

  it("one task in progress per agent: a second start is refused and changes nothing", async () => {
    const before = fileOf(b);
    const res = cli(["start", b]);
    expect(res.status).toBe(1);
    expect(res.stderr + res.stdout).toContain(a);
    expect(fileOf(b)).toBe(before);
    await expect(inGroup("todo", b)).toExist();
    await expect(badge()).toHaveText("1");
  });

  it("review --summary shows In Review within 2 s; the summary reaches the document's log", async () => {
    ok(["review", a, "--summary", "Reviewed from the command; tests green"]);
    await expect(inGroup("in-review", a)).toExist({ wait: LIVE });
    await expect(badge()).not.toExist({ wait: LIVE });
    await expect(taskDoc(a).$("select.task-doc__status")).toHaveValue("in_review", {
      wait: LIVE,
    });
    await expect(taskDoc(a).$(".task-doc__log")).toHaveText(
      expect.stringContaining("Reviewed from the command; tests green"),
      { wait: LIVE },
    );
    await shot("review");
  });

  it("block --reason shows Blocked with its reason within 2 s; unblock returns it to Todo", async () => {
    ok(["block", c, "--reason", "waiting for the API key"]);
    await expect(inGroup("blocked", c)).toExist({ wait: LIVE });
    await expect(tabPanel().$(".tasks__group--blocked")).toHaveText(
      expect.stringContaining("waiting for the API key"),
    );
    ok(["unblock", c]);
    await expect(inGroup("todo", c)).toExist({ wait: LIVE });
    expect(statusOf(c)).toBe("todo");
  });

  it("a reorder in the tab writes only backlog.yaml, and kodare-task next takes the user's top", async () => {
    await browser.waitUntil(async () => (await todoOrder()).join() === [d, b, c].join(), {
      timeout: LIVE,
      timeoutMsg: "the Todo group is not d, b, c",
    });
    const before = fileOf(c);
    await browser.execute((el) => (el as unknown as HTMLElement).focus(), await tabRow(c));
    await browser.keys(["Alt", "Home"]);
    await browser.waitUntil(async () => (await todoOrder()).join() === [c, d, b].join(), {
      timeout: 2_000,
      timeoutMsg: "the order did not change at once",
    });
    await browser.waitUntil(
      () => {
        const order = readFileSync(join(DIR, "backlog.yaml"), "utf8");
        return order.indexOf(c) !== -1 && order.indexOf(c) < order.indexOf(d);
      },
      { timeout: 5_000, timeoutMsg: "backlog.yaml was not written" },
    );
    expect(fileOf(c)).toBe(before);
    expect(ok(["next"]).startsWith(c)).toBe(true);
  });

  it("a status set in Kodare is the file's, logged as the user, as kodare-task show reads it", async () => {
    await openContextMenu(tabRow(b));
    await $("[role='menu']").$("[role='menuitem']=Set to In Review").click();
    await browser.waitUntil(() => statusOf(b) === "in_review", {
      timeout: 5_000,
      timeoutMsg: `${b} is not in review`,
    });
    const shown = ok(["show", b]);
    expect(shown).toMatch(/^status: in_review/m);
    expect(shown).toMatch(/^- .* user: /m);
  });

  it("the Tasks window's board follows the command within 2 s", async () => {
    const main = await browser.getWindowHandle();
    await tabPanel().$("button=Open Tasks window").click();
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 2, {
      timeout: 10_000,
      timeoutMsg: "the Tasks window did not open",
    });
    const board = (await browser.getWindowHandles()).find((h) => h !== main)!;
    await browser.switchToWindow(board);
    await $(".board").waitForExist({ timeout: 10_000 });
    await expect($(".board__column--todo").$(`[data-task-card='${c}']`)).toExist({ wait: 5_000 });
    // Claude has no task in progress now (a is in review): it takes the top one.
    ok(["start", c]);
    await expect($(".board__column--in-progress").$(`[data-task-card='${c}']`)).toExist({
      wait: LIVE,
    });
    await shot("window");
    await keysClosingWindow(["Control", "w"]);
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, {
      timeout: 10_000,
      timeoutMsg: "the Tasks window did not close",
    });
    await browser.switchToWindow(main);
    await expect(inGroup("in-progress", c)).toExist({ wait: LIVE });
  });

  it("done leaves the backlog and shows in Done within 2 s", async () => {
    ok(["done", a, "--summary", "Approved"]);
    await expect(taskDoc(a).$("select.task-doc__status")).toHaveValue("done", { wait: LIVE });
    await expect(inGroup("in-review", a)).not.toExist({ wait: LIVE });
    await tabPanel().$("button.tasks__fold[aria-controls$='-done-list']").click();
    await expect(inGroup("done", a)).toBeDisplayed({ wait: LIVE });
    expect(statusOf(a)).toBe("done");
    // Done tasks leave the order file.
    expect(readFileSync(join(DIR, "backlog.yaml"), "utf8")).not.toContain(a);
  });

  it("kodare-task archive moves a done task: it leaves Done for Archived and its document turns read-only", async () => {
    // TASK-000050.
    const res = cli(["archive", b]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("only a done task");
    const out = ok(["archive", a]);
    expect(out).toContain(join(DIR, "archive"));
    expect(existsSync(join(DIR, `${a}.md`))).toBe(false);
    await expect(inGroup("done", a)).not.toExist({ wait: LIVE });
    await tabPanel().$(".tasks__group--archived button.tasks__fold").click();
    await expect(inGroup("archived", a)).toBeDisplayed({ wait: LIVE });
    await expect(taskDoc(a).$(".task-doc__note")).toHaveText(expect.stringContaining("read-only"), {
      wait: LIVE,
    });
    await expect(taskDoc(a).$("select.task-doc__status")).toBeDisabled();
    expect(ok(["show", a])).toMatch(/^archived \(read-only\)/);
    await shot("archived");
  });

  it("delete is the user's: refused for Claude; Delete… in the tab asks, removes it, and its ID is not reused", async () => {
    const refused = cli(["delete", d]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("does not delete tasks");
    expect(existsSync(join(DIR, `${d}.md`))).toBe(true);
    await openContextMenu(tabRow(d));
    await $("[role='menu']").$("[role='menuitem']=Delete…").click();
    const dialog = $("[role='alertdialog']");
    await expect(dialog).toBeDisplayed({ wait: 5_000 });
    await dialog.$("button=Delete").click();
    await browser.waitUntil(() => !existsSync(join(DIR, `${d}.md`)), {
      timeout: 5_000,
      timeoutMsg: `${d} was not deleted`,
    });
    await expect(tabRow(d)).not.toExist({ wait: LIVE });
    expect(readFileSync(join(DIR, "deleted.yaml"), "utf8")).toContain(`- ${d}`);
    expect(readFileSync(join(DIR, "backlog.yaml"), "utf8")).not.toContain(d);
    const next = create("After the delete");
    expect(Number(next.slice(5))).toBeGreaterThan(Number(d.slice(5)));
  });
});
