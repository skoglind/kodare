// M9 end-to-end coverage: the Workspace tab and the Git widget (T-M9-04, AC-M9-13). Beta becomes a Git repository
// with one changed file; clicking it in the widget opens it in Documents.
//
// The app starts with alpha and beta (wdio.conf.ts).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clickElement, expectSaved, showLeftTab } from "../helpers";
import { E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";

function git(...args: string[]) {
  const res = spawnSync(
    "git",
    [
      "-c",
      "user.name=E2E",
      "-c",
      "user.email=e2e@example.com",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd: BETA, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } },
  );
  if (res.status !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
}

describe("M9 Workspace and Git", () => {
  before(async () => {
    writeFileSync(join(BETA, "notes.md"), "# Notes\n");
    git("init", "-q");
    git("add", "-A"); // with the worklog files Kodare created when beta opened
    git("commit", "-q", "-m", "First notes");
    writeFileSync(join(BETA, "notes.md"), "# Notes\n\nChanged.\n");
    await $(`.tab__label[title='${BETA}']`).click();
  });

  it("the Git widget shows the branch, the change and the last commit; a click opens the file's diff (AC-M9-13, F14-12)", async () => {
    await $(B).$("button=Workspace").click();
    const widget = $(`${B} section.widget[aria-labelledby$='-git-title']`);
    await expect(widget).toHaveText(expect.stringContaining("main"), { wait: 10_000 });
    // Grouped (T-INV-35, D-196): the "Changes" heading with its count; the row named by its path and change.
    await expect(widget).toHaveText(expect.stringContaining("Changes"));
    // The last commit is a commit row (its subject is in a clipped span: matched by its DOM text).
    await expect(widget.$("ul[aria-label='Last commit']").$("button*=First notes")).toBeExisting();
    await widget.$("button[aria-label='notes.md, modified']").click();
    await expect($(`${B} [role='tab'][data-doc-id='notes.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
      { wait: 5_000 },
    );
    await expect($(`${B} .documents__modes`).$("button=Diff")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect($(`${B} pre[aria-label='Changes in notes.md']`)).toHaveText(
      expect.stringContaining("+Changed."),
      { wait: 5_000 },
    );
  });

  it("a commit outside Kodare refreshes the widget within a second or two (AC-M9-12)", async () => {
    git("add", "-A"); // the worklog folder may have appeared after the first commit
    git("commit", "-q", "-m", "Second notes");
    const widget = $(`${B} section.widget[aria-labelledby$='-git-title']`);
    await expect(widget).toHaveText(expect.stringContaining("Clean"), { wait: 3_000 });
    await expect(widget.$("ul[aria-label='Last commit']").$("button*=Second notes")).toBeExisting();
  });

  it("the statusbar shows beta's branch, clean, from the same source (AC-M9-15)", async () => {
    const bar = $("footer[aria-label='Status bar']");
    await expect(bar).toHaveText(expect.stringContaining("main"), { wait: 5_000 });
    await expect(bar).toHaveText(expect.stringContaining("✓"));
  });

  it("the statusbar keeps Kodare's version in a window wide enough for it (TASK-000048, WB-32)", async () => {
    const version = $("footer[aria-label='Status bar'] .statusbar__build");
    await expect(version).toHaveText(expect.stringMatching(/^v\d+\.\d+\.\d+/));
    const { bar, text } = await browser.execute(() => {
      const el = document.querySelector<HTMLElement>("footer .statusbar__build")!;
      const range = document.createRange();
      range.selectNodeContents(el);
      return {
        bar: document.querySelector<HTMLElement>("footer[aria-label='Status bar']")!.clientWidth,
        text: range.getBoundingClientRect().width,
      };
    });
    // Room for the fields and the version twice over (its mirror on the left): it must be shown.
    expect(bar).toBeGreaterThan(900);
    expect(text).toBeGreaterThan(0);
    await expect(version).not.toHaveAttribute("data-dropped");
    await expect(version).toBeDisplayed();
  });

  it("the statusbar's Git field is a button to the Git widget; with the keyboard the focus follows (T-INV-51, D-196)", async () => {
    const field = $("footer[aria-label='Status bar'] button.statusbar__git");
    const workspaceTab = $(`${B} [id^='left-tab-'][id$='-workspace']`);
    await $(`${B} [id^='left-tab-'][id$='-files']`).click();
    await expect(workspaceTab).toHaveAttribute("aria-selected", "false");
    // A click: the Workspace tab, the Git widget expanded; the focus goes back to the terminal (T-UX-01).
    await field.click();
    await expect(workspaceTab).toHaveAttribute("aria-selected", "true");
    await expect($(`${B} [id$='-git-title']`)).toHaveAttribute("aria-expanded", "true");
    await $(`${B} [id^='left-tab-'][id$='-files']`).click();
    // Enter on the focused field: the same, and the focus on the widget's header.
    await browser.execute(() =>
      document.querySelector<HTMLElement>("footer button.statusbar__git")?.focus(),
    );
    await browser.keys(["Enter"]);
    await expect(workspaceTab).toHaveAttribute("aria-selected", "true");
    await browser.waitUntil(
      () => browser.execute(() => document.activeElement?.id.endsWith("-git-title") ?? false),
      { timeout: 5_000, timeoutMsg: "the Git widget's header did not get the focus" },
    );
  });

  it("a widget is removed with ⋯ and added back with + Add widget, a tab turned on and off with ⌄ — saved at once to the project's shared config.json; the global file is untouched (AC-M9-16, AC-M9-20, Q2, TASK-000109)", async () => {
    const globalFile = join(E2E_TMP, "config/kodare/settings.json");
    const globalBefore = existsSync(globalFile) ? readFileSync(globalFile) : null;
    const config = () => JSON.parse(readFileSync(join(BETA, ".kodare/config.json"), "utf8"));
    const gitWidget = $(`${B} section.widget[aria-labelledby$='-git-title']`);
    await $(`${B} [id^='left-tab-'][id$='-workspace']`).click();
    await gitWidget.waitForExist({ timeout: 5_000 });
    // ⋯ › Remove from Workspace (no Hide any more).
    await clickElement($(`${B} button[aria-label='Git options']`));
    await $("[role='menu'][aria-label='Git options']").$("button*=Remove from Workspace").click();
    await expect(gitWidget).not.toBeExisting({ wait: 5_000 });
    // The widgets are shareable (Q2, D-147): set nowhere in the project, they go to .kodare/config.json.
    await browser.waitUntil(
      () =>
        existsSync(join(BETA, ".kodare/config.json")) &&
        config().workspace?.widgets?.find((w: { id: string }) => w.id === "git")?.visible === false,
      { timeout: 5_000, timeoutMsg: "the removal was not written to config.json" },
    );
    expect(config().workspace.widgets[0]).toEqual({ id: "decisions", visible: true });
    // + Add widget lists it with what it shows, and puts it back (last).
    await clickElement($(`${B} button.widgets__add`));
    await $("[role='menu'][aria-label='Add widget']")
      .$("button*=Branch, changes and recent commits")
      .click();
    await expect(gitWidget).toBeExisting({ wait: 5_000 });
    await browser.waitUntil(() => config().workspace.widgets.at(-1)?.id === "git", {
      timeout: 5_000,
      timeoutMsg: "the added widget was not written last",
    });
    // The tab row's ⌄: Activity starts off (DEC-000051 default_tabs), on and off again.
    await showLeftTab(B, "Activity");
    await expect($(`${B} [id^='left-tab-'][id$='-activity']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await $(`${B} button.panel__tabs-more`).click();
    await $("[role='menu'][aria-label='Tabs']").$("button*=Activity").click();
    await expect($(`${B} [id^='left-tab-'][id$='-activity']`)).not.toBeExisting({ wait: 5_000 });
    // Neither write touched the global file (AC-M9-20): byte-identical, or still absent.
    const globalAfter = existsSync(globalFile) ? readFileSync(globalFile) : null;
    expect(globalAfter === null ? null : globalAfter.toString("utf8")).toBe(
      globalBefore === null ? null : globalBefore.toString("utf8"),
    );
  });

  it("the project's own exclude patterns are set in Settings and shared through config.json (T-INV-76, SET-07, D-198)", async () => {
    await $(`${B} [role='tablist'][aria-label='Right panel']`).$("button=Settings").click();
    const view = $(`${B} .settings`);
    await view.waitForDisplayed({ timeout: 5_000 });
    const control = "textarea[aria-label='Excluded patterns in this project']";
    const field = view.$(control);
    await field.scrollIntoView();
    // Two lines; WebKitWebDriver drops a "\n" inside setValue, so the line break is a real Enter.
    await field.setValue("*.log");
    await browser.keys(["Enter"]);
    for (const ch of "scratch/") await browser.keys([ch]);
    // Saved when the field is left.
    await view.$("#settings-project-files-search").click();
    await expectSaved();
    // Set nowhere in the project: shared, in .kodare/config.json.
    const written = JSON.parse(readFileSync(join(BETA, ".kodare/config.json"), "utf8"));
    expect(written.explorer.exclude).toEqual(["*.log", "scratch/"]);
    // Where it comes from is in Advanced › Where each value comes from (no "Now:" line, DEC-000051; TASK-000112); the
    // list is inside a closed Advanced, so its text is read from the page.
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const list = document.querySelector(
            "[aria-label='beta'] dl[aria-label='Where the shared settings come from']",
          );
          const term = [...(list?.querySelectorAll("dt") ?? [])].find(
            (dt) => dt.textContent === "Excluded files",
          );
          return term?.nextElementSibling?.textContent === "Shared: .kodare/config.json";
        }),
      { timeout: 5_000, timeoutMsg: "Excluded files is not listed as shared in config.json" },
    );
    // Emptied: the key is removed again, for the rest of the run.
    // Emptied with keys: clearValue sends no input event, so React would not see it.
    await field.click();
    await browser.keys(["Control", "a"]);
    await browser.keys(["Backspace"]);
    await view.$("#settings-project-files-search").click();
    await browser.waitUntil(
      () =>
        JSON.parse(readFileSync(join(BETA, ".kodare/config.json"), "utf8")).explorer?.exclude ===
        undefined,
      { timeout: 5_000, timeoutMsg: "explorer.exclude was not removed from config.json" },
    );
  });

  it("switching Files | Workspace keeps the Files tree's scroll position (AC-M9-04, F-M9-R-06)", async () => {
    // A tree longer than the panel: a folder of 150 files, expanded.
    const dir = join(BETA, "scroll-check");
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 150; i++)
      writeFileSync(join(dir, `f${String(i).padStart(3, "0")}.txt`), "");
    try {
      const files = $(`${B} [id^='left-tab-'][id$='-files']`);
      const workspace = $(`${B} [id^='left-tab-'][id$='-workspace']`);
      await files.click();
      await $(`${B} [role='treeitem'][data-path='scroll-check']`).click();
      await expect($(`${B} [role='treeitem'][data-path='scroll-check/f000.txt']`)).toBeExisting({
        wait: 5_000,
      });
      // The scroll position and the first row drawn at the top of the tree.
      const position = () =>
        browser.execute((sel: string) => {
          const tree = document.querySelector<HTMLElement>(sel);
          if (!tree) return { top: -1, row: null };
          const edge = tree.getBoundingClientRect().top;
          const row = [...tree.querySelectorAll<HTMLElement>("[role='treeitem']")].find(
            (r) => r.getBoundingClientRect().bottom > edge + 1,
          );
          return { top: tree.scrollTop, row: row?.dataset.path ?? null };
        }, `${B} .explorer__tree`);
      // Scrolled the way the user does: End moves the focus to the last row and the tree follows it (a scrollTop set
      // from outside would be taken back to keep the focused folder row in view).
      await browser.keys(["End"]);
      // Let the virtualised tree draw the rows of the new position.
      await browser.waitUntil(async () => (await position()).row?.startsWith("scroll-check/f"), {
        timeout: 5_000,
        timeoutMsg: "the tree did not scroll into the long folder",
      });
      const before = await position();
      expect(before.top).toBeGreaterThan(100);
      await workspace.click();
      await expect(workspace).toHaveAttribute("aria-selected", "true");
      await files.click();
      await expect(files).toHaveAttribute("aria-selected", "true");
      // The same position, and its rows drawn (a virtualised tree that measured itself as 0 high while hidden
      // would not).
      expect(await position()).toEqual(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
