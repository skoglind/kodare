// Documents coverage the panel's unit tests cannot give (T-INV-68, DOC-26): the tab menu's Save all / Close all to a
// side and Close others on real tabs, a tab row that overflows, inline blame from real Git, and drafts recovered after
// the app was killed. Jira and pull-request tabs are jira.e2e.ts and github.e2e.ts.
//
// The app starts with alpha and beta (wdio.conf.ts); this spec works in beta's `docs-e2e/` folder. Beta is a Git
// repository only while this spec runs (its `.git` is removed at the end; github.e2e.ts makes its own). The last case
// kills the app and starts it again.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { doubleClick, openContextMenu, refreshFiles } from "../helpers";
import { E2E_APPLICATION, E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const TREE = `${B} [role='tree'][aria-label='Files']`;
const DIR = "docs-e2e";
const row = (path: string) => $(`${TREE} [data-path='${path}']`);
const tab = (path: string) => $(`${B} [role='tab'][data-doc-id='${path}']`);
const contents = (title: string) => $(`${B} .cm-content[aria-label='Contents of ${title}']`);
const TABS = `${B} [role='tablist'][aria-label='Open documents']`;
const GLOBAL_SETTINGS = join(E2E_TMP, "config/kodare/settings.json");
const DRAFTS = join(E2E_TMP, "state/kodare/drafts");

function file(rel: string, content = "") {
  const path = join(BETA, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

function git(...args: string[]) {
  const res = spawnSync(
    "git",
    [
      "-c",
      "user.name=E2E Blame",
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

/** Opens `rel` as a kept tab (a double click, not a preview). */
async function open(rel: string) {
  await row(rel).waitForExist({ timeout: 5_000 });
  await doubleClick(row(rel));
  await tab(rel).waitForExist({ timeout: 5_000 });
}

/** Switches the active tab to Edit and types `text` at the end of the file. */
async function typeAtEnd(title: string, text: string) {
  await $(`${B} .documents__modes`).$("button=Edit").click();
  const content = contents(title);
  await content.waitForExist({ timeout: 5_000 });
  await content.click();
  await browser.keys(["Control", "End"]);
  for (const ch of text) await browser.keys([ch]);
}

/** Every file below `dir`, recursively. */
function filesBelow(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));
}

describe("Documents: tab menu, overflow, blame and drafts (T-INV-68, DOC-26)", () => {
  before(async () => {
    for (const name of ["a", "b", "c", "d"]) file(`${DIR}/${name}.txt`, `${name}\n`);
    for (let i = 1; i <= 24; i++)
      file(`${DIR}/many/tab-${String(i).padStart(2, "0")}.txt`, `${i}\n`);
    file(`${DIR}/blamed.txt`, "first line\nsecond line\n");
    file(`${DIR}/draft.txt`, "kept\n");
    git("init", "-q");
    git("add", `${DIR}/blamed.txt`);
    git("commit", "-q", "-m", "Add the blamed file");
    await $(`.tab__label[title='${BETA}']`).click();
    await refreshFiles(B);
    await row(DIR).waitForExist({ timeout: 10_000 });
    await row(DIR).click(); // expanded: watched
    await row(`${DIR}/a.txt`).waitForExist({ timeout: 5_000 });
  });

  // Later specs find beta as before: no repository, no folder of this spec (its tabs are closed by the last case).
  after(() => {
    rmSync(join(BETA, ".git"), { recursive: true, force: true });
    rmSync(join(BETA, DIR), { recursive: true, force: true });
  });

  it("the tab menu saves the dirty tabs of one side, closes to a side (the tab included) and closes the others", async () => {
    for (const name of ["a", "b", "c", "d"]) await open(`${DIR}/${name}.txt`);
    await tab(`${DIR}/b.txt`).click();
    await typeAtEnd("b.txt", "B");
    await tab(`${DIR}/d.txt`).click();
    await typeAtEnd("d.txt", "D");
    // Save all to the right of c: d is saved, b (on the left) is not.
    await openContextMenu(tab(`${DIR}/c.txt`));
    await $("[role='menu']").$("[role='menuitem']*=Save all to the right").click();
    await browser.waitUntil(() => readFileSync(join(BETA, DIR, "d.txt"), "utf8") === "d\nD", {
      timeout: 5_000,
      timeoutMsg: "Save all to the right did not save d.txt",
    });
    expect(readFileSync(join(BETA, DIR, "b.txt"), "utf8")).toBe("b\n");
    // Close all to the right of c: c and d close (D-066), a and b stay.
    await openContextMenu(tab(`${DIR}/c.txt`));
    await $("[role='menu']").$("[role='menuitem']=Close all to the right").click();
    await expect(tab(`${DIR}/c.txt`)).not.toExist({ wait: 5_000 });
    await expect(tab(`${DIR}/d.txt`)).not.toExist();
    await expect(tab(`${DIR}/a.txt`)).toExist();
    // Close others from a: b has unsaved changes, so it is asked about; Discard closes it unsaved.
    await openContextMenu(tab(`${DIR}/a.txt`));
    await $("[role='menu']").$("[role='menuitem']=Close others").click();
    const discard = $(`${B} [role='alertdialog']`).$("button=Discard");
    await discard.waitForExist({ timeout: 5_000 });
    await discard.click();
    await expect(tab(`${DIR}/b.txt`)).not.toExist({ wait: 5_000 });
    await expect(tab(`${DIR}/a.txt`)).toHaveAttribute("aria-selected", "true");
    expect(readFileSync(join(BETA, DIR, "b.txt"), "utf8")).toBe("b\n");
  });

  it("a tab row with more tabs than fit scrolls, keeps the active tab in view and lists every tab under ▾", async () => {
    await row(`${DIR}/many`).click();
    await row(`${DIR}/many/tab-01.txt`).waitForExist({ timeout: 5_000 });
    for (let i = 1; i <= 24; i++) await open(`${DIR}/many/tab-${String(i).padStart(2, "0")}.txt`);
    const overflow = () =>
      browser.execute((sel: string) => {
        const list = document.querySelector<HTMLElement>(sel)!;
        const active = list.querySelector<HTMLElement>("[role='tab'][aria-selected='true']")!;
        const a = active.getBoundingClientRect();
        const l = list.getBoundingClientRect();
        return {
          scrolls: list.scrollWidth > list.clientWidth,
          activeInView: a.left >= l.left - 1 && a.right <= l.right + 1,
          active: active.getAttribute("data-doc-id"),
        };
      }, TABS);
    const last = await overflow();
    expect(last.scrolls).toBe(true);
    expect(last.active).toBe(`${DIR}/many/tab-24.txt`);
    expect(last.activeInView).toBe(true);
    // ▾ lists every open tab; choosing the first one shows it, scrolled into view.
    await $(`${B} button[aria-label='List of open documents']`).click();
    const menu = $("[role='menu'][aria-label='Open documents']");
    await menu.waitForExist({ timeout: 5_000 });
    expect((await menu.$$("[role='menuitem']")).length).toBeGreaterThanOrEqual(25);
    await menu.$("[role='menuitem']*=tab-01.txt").click();
    await expect(tab(`${DIR}/many/tab-01.txt`)).toHaveAttribute("aria-selected", "true", {
      wait: 5_000,
    });
    await browser.waitUntil(async () => (await overflow()).activeInView, {
      timeout: 5_000,
      timeoutMsg: "the chosen tab was not scrolled into view",
    });
    // Close the others again (the active tab is in view, so its menu is too).
    await openContextMenu(tab(`${DIR}/many/tab-01.txt`));
    await $("[role='menu']").$("[role='menuitem']=Close others").click();
    await expect(tab(`${DIR}/many/tab-24.txt`)).not.toExist({ wait: 5_000 });
    await expect(tab(`${DIR}/a.txt`)).not.toExist();
  });

  it("Edit shows the caret line's blame from Git; a click opens its commit", async () => {
    await open(`${DIR}/blamed.txt`);
    await $(`${B} .documents__modes`).$("button=Edit").click();
    const content = contents("blamed.txt");
    await content.waitForExist({ timeout: 5_000 });
    await content.click();
    await browser.keys(["Control", "Home"]);
    const blame = $(`${B} .cm-inline-blame`);
    await expect(blame).toHaveAttribute("title", expect.stringContaining("Add the blamed file"), {
      wait: 10_000,
    });
    await expect(blame).toHaveAttribute("title", expect.stringContaining("E2E Blame"));
    await $(`${B} .cm-inline-blame--link`).click();
    await expect($(`${B} [role='tab'][data-doc-id^='/view/commit:']`)).toHaveAttribute(
      "aria-selected",
      "true",
      { wait: 5_000 },
    );
  });

  it("a draft of unsaved text survives the app being killed and is restored as unsaved changes (J12)", async () => {
    // Drafts are opt-in (documents.keepDrafts, D-144); the global settings file is read again when it changes.
    const settings = JSON.parse(readFileSync(GLOBAL_SETTINGS, "utf8")) as Record<string, unknown>;
    writeFileSync(
      GLOBAL_SETTINGS,
      JSON.stringify({
        ...settings,
        documents: { ...(settings.documents ?? {}), keepDrafts: true },
      }),
    );
    await browser.pause(1_000);
    await open(`${DIR}/draft.txt`);
    await typeAtEnd("draft.txt", "unsaved");
    // A draft is written 2 s after the last change (DRAFT_DELAY_MS).
    await browser.waitUntil(() => filesBelow(DRAFTS).length > 0, {
      timeout: 10_000,
      timeoutMsg: "no draft was written",
    });
    // Killed: no flush, no question, nothing saved.
    spawnSync("pkill", ["-KILL", "-f", `^${E2E_APPLICATION}`]);
    expect(readFileSync(join(BETA, DIR, "draft.txt"), "utf8")).toBe("kept\n");
    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [BETA] },
    } as WebdriverIO.Capabilities);
    await $("#app-root").waitForExist({ timeout: 10_000 });
    await $(`.project${B}:not([hidden])`).waitForExist({ timeout: 15_000 });
    const card = $(".notice-strip [role='group'][aria-label='Recover unsaved changes']");
    await card.waitForExist({ timeout: 15_000 });
    await card.$("button[aria-label='Restore draft.txt']").click();
    await expect(tab(`${DIR}/draft.txt`)).toHaveAttribute("aria-selected", "true", {
      wait: 10_000,
    });
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await expect(contents("draft.txt")).toHaveText(expect.stringContaining("unsaved"), {
      wait: 5_000,
    });
    // Restored as unsaved changes: the file is written only by Save, which also ends the draft.
    expect(readFileSync(join(BETA, DIR, "draft.txt"), "utf8")).toBe("kept\n");
    await contents("draft.txt").click();
    await browser.keys(["Control", "s"]);
    await browser.waitUntil(
      () => readFileSync(join(BETA, DIR, "draft.txt"), "utf8") === "kept\nunsaved",
      { timeout: 5_000, timeoutMsg: "Ctrl+S did not save the restored text" },
    );
    await browser.waitUntil(() => filesBelow(DRAFTS).length === 0, {
      timeout: 10_000,
      timeoutMsg: "the draft was not removed after the save",
    });
    // Every tab closed and saved so, before the folder goes (after): later specs restore none of them.
    await openContextMenu(tab(`${DIR}/draft.txt`));
    await $("[role='menu']").$("[role='menuitem']=Close all").click();
    await browser.waitUntil(
      () =>
        !(
          JSON.parse(readFileSync(join(BETA, ".kodare/project.json"), "utf8")) as {
            documents: { tabs: { path: string }[] };
          }
        ).documents.tabs.some((t) => t.path.startsWith(`${DIR}/`)),
      { timeout: 10_000, timeoutMsg: "the closed tabs stayed in project.json" },
    );
  });
});
