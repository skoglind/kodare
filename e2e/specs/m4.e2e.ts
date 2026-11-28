// M4 end-to-end coverage: watching (T-M4-03), file sync (T-M4-04), settings reload (T-M4-05), close flows (T-M4-06).
//
// The app starts with alpha and beta (wdio.conf.ts); this spec works in beta's `m4/` folder.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doubleClick, refreshFiles } from "../helpers";
import { E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const TREE = `${B} [role='tree'][aria-label='Files']`;
const row = (path: string) => $(`${TREE} [data-path='${path}']`);

function file(rel: string, content = "") {
  const path = join(BETA, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

describe("M4 reliability", () => {
  before(async () => {
    file("m4/keep.txt", "keep\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await refreshFiles(B);
    await row("m4").waitForExist({ timeout: 10_000 });
    await row("m4").click(); // expanded: watched
    await row("m4/keep.txt").waitForExist({ timeout: 5_000 });
    // The new watch set reaches the backend after a 100 ms debounce and an IPC call.
    await browser.pause(600);
  });

  it("files created, renamed and deleted outside Kodare appear in the tree (AC-M4-02)", async () => {
    // 1 s in the AC; WebDriver's own round trips are allowed on top.
    const within = { timeout: 2_000 };
    file("m4/created.txt", "x");
    await row("m4/created.txt").waitForExist(within);
    renameSync(join(BETA, "m4/created.txt"), join(BETA, "m4/renamed.txt"));
    await row("m4/renamed.txt").waitForExist(within);
    await expect(row("m4/created.txt")).not.toExist();
    // Moved out of the project folder: gone from the tree (nothing is deleted).
    mkdirSync(join(BETA, "..", "m4-outside"), { recursive: true });
    renameSync(
      join(BETA, "m4/renamed.txt"),
      join(BETA, "..", "m4-outside", `renamed-${Date.now()}.txt`),
    );
    await row("m4/renamed.txt").waitForExist({ ...within, reverse: true });
    // A new folder in the root (the root is always watched).
    mkdirSync(join(BETA, "m4-dir"), { recursive: true });
    await row("m4-dir").waitForExist(within);
    expect(existsSync(join(BETA, "m4/keep.txt"))).toBe(true);
  });

  it("a deleted file and a deleted expanded folder leave the tree; a change shows within about a second (AC-M4-02)", async () => {
    file("m4/sub/inner.txt", "x");
    await row("m4/sub").waitForExist({ timeout: 2_000 });
    await row("m4/sub").click(); // expanded
    await row("m4/sub/inner.txt").waitForExist({ timeout: 5_000 });
    // Time from the change to the row: 1 s in the AC, plus WebDriver's own polling (F-T-M4-03-08).
    const started = Date.now();
    file("m4/timed.txt", "x");
    await row("m4/timed.txt").waitForExist({ timeout: 2_000, interval: 50 });
    expect(Date.now() - started).toBeLessThan(1_500);
    // Deleted (fixture files of this spec, inside the E2E project folder).
    rmSync(join(BETA, "m4/timed.txt"));
    await row("m4/timed.txt").waitForExist({ timeout: 2_000, reverse: true });
    rmSync(join(BETA, "m4/sub"), { recursive: true });
    await row("m4/sub").waitForExist({ timeout: 2_000, reverse: true });
    await expect(row("m4/sub/inner.txt")).not.toExist();
  });

  it("file sync: a clean document reloads, edits meet a conflict, the own save is quiet, a deletion is shown (AC-M4-03, -04, -06, -07)", async () => {
    file("m4/sync.txt", "one\n");
    await row("m4/sync.txt").waitForExist({ timeout: 2_000 });
    await row("m4/sync.txt").click();
    const content = $(`${B} .cm-content[aria-label='Contents of sync.txt']`);
    await content.waitForExist({ timeout: 5_000 });
    await browser.pause(400); // the open file's folder is watched (already, here: m4 is expanded)
    // Clean: reloaded in place, with the indication.
    file("m4/sync.txt", "one\ntwo\n");
    await browser.waitUntil(async () => (await content.getText()).includes("two"), {
      timeout: 2_000,
      timeoutMsg: "the clean document did not reload",
    });
    await expect($(`${B} .documents__sync--info`)).toHaveText("Reloaded from disk");
    // Unsaved edits, then a change on disk: conflict.
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await content.click();
    await browser.keys(["End"]);
    for (const ch of "mine") await browser.keys([ch]);
    file("m4/sync.txt", "theirs, a longer line\n");
    const banner = $(`${B} .documents__sync--warning`);
    await banner.waitForExist({ timeout: 2_000 });
    await expect(banner).toHaveText(
      expect.stringContaining("changed on disk while you have unsaved changes"),
    );
    await banner.$("button=Discard mine and reload…").click();
    await $("[role='alertdialog']").$("button=Discard mine").click();
    await browser.waitUntil(async () => (await content.getText()).includes("theirs"), {
      timeout: 2_000,
      timeoutMsg: "the disk version was not loaded",
    });
    // The app's own save: nothing happens — no conflict and no reload (F-M4-T-02).
    const info = $(`${B} .documents__sync--info`);
    await info.waitForExist({ timeout: 3_000, reverse: true }); // the discard's indication is over
    await content.click();
    for (const ch of "!") await browser.keys([ch]);
    await browser.keys(["Control", "s"]);
    await browser.pause(800);
    await expect($(`${B} .documents__sync--warning`)).not.toExist();
    await expect(info).not.toExist();
    // Deleted on disk (this spec's fixture): shown, with Save to recreate.
    rmSync(join(BETA, "m4/sync.txt"));
    await banner.waitForExist({ timeout: 2_000 });
    await expect(banner).toHaveText(expect.stringContaining("was deleted on disk"));
    await banner.$("button=Save (recreate)").click();
    await browser.waitUntil(() => existsSync(join(BETA, "m4/sync.txt")), {
      timeout: 2_000,
      timeoutMsg: "Save did not recreate the file",
    });
  });

  it("preview tabs: a click previews and the next click replaces it; a double click or an edit keeps it (AC-M4-16)", async () => {
    file("m4/p1.txt", "p1\n");
    file("m4/p2.txt", "p2\n");
    file("m4/p3.txt", "p3\n");
    await row("m4/p3.txt").waitForExist({ timeout: 2_000 });
    const tab = (path: string) => $(`${B} [role='tab'][data-doc-id='${path}']`);
    await row("m4/p1.txt").click();
    await expect(tab("m4/p1.txt")).toHaveAttribute("aria-label", "p1.txt, preview");
    await row("m4/p2.txt").click();
    await tab("m4/p2.txt").waitForExist({ timeout: 5_000 });
    await expect(tab("m4/p1.txt")).not.toExist();
    // A double click keeps it; the next click opens a new preview beside it.
    await doubleClick(row("m4/p2.txt"));
    await expect(tab("m4/p2.txt")).toHaveAttribute("aria-label", "p2.txt");
    await row("m4/p3.txt").click();
    await expect(tab("m4/p3.txt")).toHaveAttribute("aria-label", "p3.txt, preview");
    await expect(tab("m4/p2.txt")).toExist();
    // An edit keeps it too.
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await $(`${B} .cm-content[aria-label='Contents of p3.txt']`).click();
    await browser.keys(["!"]);
    await expect(tab("m4/p3.txt")).toHaveAttribute("aria-label", "p3.txt, unsaved changes");
    await row("m4/p1.txt").click();
    await tab("m4/p1.txt").waitForExist({ timeout: 5_000 });
    await expect(tab("m4/p3.txt")).toExist();
    // Leave nothing dirty for the later steps.
    await tab("m4/p3.txt").click();
    await browser.keys(["Control", "s"]);
    await expect(tab("m4/p3.txt")).toHaveAttribute("aria-label", "p3.txt");
  });

  it("structured files open as a tree: expand, filter, copy path; CSS declarations open Edit (AC-M4-17, -19)", async () => {
    file(
      "m4/data.json",
      '{\n  "name": "m4",\n  "deps": { "react": "19", "zustand": "5" },\n  "list": [1, 2, 3]\n}\n',
    );
    file("m4/style.css", "a {\n  color: red;\n}\n@media print {\n  .x { margin: 0 }\n}\n");
    await row("m4/data.json").waitForExist({ timeout: 2_000 });
    const DOC = `${B} [role='tree'][aria-label='Tree of data.json']`;
    const node = (tree: string, id: string) => $(`${tree} [data-node='${id}']`);
    await doubleClick(row("m4/data.json"));
    await $(DOC).waitForExist({ timeout: 5_000 });
    // Opens fully expanded (D-064); no View mode beside Tree / Edit.
    await expect(node(DOC, "deps")).toHaveAttribute("aria-expanded", "true");
    await expect(node(DOC, "deps.zustand")).toExist();
    await expect(node(DOC, "list")).toHaveText(expect.stringContaining("[3]"));
    await expect($(`${B} .documents__modes`).$("button=View")).not.toExist();
    await node(DOC, "deps").click();
    await expect(node(DOC, "deps.zustand")).not.toExist();
    await node(DOC, "deps").click();
    await $(`${B} input[aria-label='Filter data.json']`).setValue("react");
    await expect(node(DOC, "deps.react")).toExist();
    await expect(node(DOC, "name")).not.toExist();
    await $(`${B} input[aria-label='Filter data.json']`).clearValue();
    // CSS: the at-rule holds its rule; a click on a declaration opens Edit at its line.
    await doubleClick(row("m4/style.css"));
    const CSS = `${B} [role='tree'][aria-label='Tree of style.css']`;
    await $(CSS).waitForExist({ timeout: 5_000 });
    await expect(node(CSS, "@media print > .x > margin")).toExist();
    await node(CSS, "a > color").click();
    await expect($(`${B} .documents__modes`).$("button=Edit")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect($(`${B} .cm-lineNumbers`)).toExist();
  });

  it("settings files are reloaded when they change; an invalid edit keeps the previous settings (AC-M4-08)", async () => {
    const notices = async () =>
      (await $$(".notice__text").map((n) => n.getProperty("textContent"))).map(String);
    file("m4/hide-me.txt", "x");
    await row("m4/hide-me.txt").waitForExist({ timeout: 2_000 });
    // The project's exclude patterns: the tree follows.
    file(".kodare/settings.json", JSON.stringify({ explorer: { exclude: ["hide-me.txt"] } }));
    await row("m4/hide-me.txt").waitForExist({ timeout: 3_000, reverse: true });
    // Broken by an edit: the previous patterns stay, with a notice.
    file(".kodare/settings.json", '{ "explorer": { "exclude": ["hide-me.txt"] ');
    await browser.waitUntil(
      async () => (await notices()).some((t) => t.includes("previous settings stay in use")),
      { timeout: 3_000, timeoutMsg: "no notice about the invalid project settings" },
    );
    await browser.pause(300);
    await expect(row("m4/hide-me.txt")).not.toExist();
    // Fixed (no patterns): the file shows again.
    file(".kodare/settings.json", "{}");
    await row("m4/hide-me.txt").waitForExist({ timeout: 3_000 });
    // The global file: a new font size reaches the terminals.
    const global = join(E2E_TMP, "config/kodare/settings.json");
    const terminal = $(`${B} [data-terminal-role='personal'] .terminal__xterm`);
    writeFileSync(
      global,
      JSON.stringify({
        claude: { autoStart: false, autoInstall: false },
        terminal: { fontSize: 17 },
      }),
    );
    await browser.waitUntil(async () => (await terminal.getAttribute("data-font-size")) === "17", {
      timeout: 3_000,
      timeoutMsg: "the terminal did not take the new font size",
    });
    // An invalid edit is reported, and the font size stays.
    const before = (await notices()).length;
    writeFileSync(global, '{ "claude": { "autoStart": false, ');
    // The notice about this file, not just any new one (F-M4-T-05).
    await browser.waitUntil(
      async () =>
        (await notices()).slice(before).some((t) => t.includes("previous settings stay in use")),
      { timeout: 3_000, timeoutMsg: "no notice about the invalid global settings" },
    );
    expect(await terminal.getAttribute("data-font-size")).toBe("17");
    writeFileSync(global, JSON.stringify({ claude: { autoStart: false, autoInstall: false } }));
  });
});
