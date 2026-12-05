// TASK-000090 (DEC-000042): the Documents window — the Documents panel's tabs, New file and editor in a window of their
// own, following the main window's active project, with `documents.openIn` choosing where files open.
//
// - The panel's button opens the window; it names the active project.
// - With "Open documents in: Documents window", a file opened from the Explorer opens in the window (not the panel);
//   it is edited and saved there.
// - "Move to panel" takes a tab with its unsaved changes to the main window's panel, "Move to window" back.
// - The window follows the active project tab: another project shows its own tabs, and back.
// - Closing the window with unsaved changes asks (Cancel keeps it open; Save saves and closes); closing a project
//   takes the window's unsaved documents back into the panel, where its close question asks.
// - Its terminal pane (TASK-000100, DEC-000049): shown with its button, it starts in the active document's folder and
//   follows the next document's folder with a `cd`; while a command runs it offers the folder instead, which a click
//   types; Ctrl+J hides it; it is shown again when the window reopens, and closing the window ends its shell.
// - While a command runs in it (TASK-000117), closing the project in the main window lists it with the running jobs,
//   and closing the window asks the same question (Cancel keeps both; Close anyway closes and ends the command).
// - Its minimap (TASK-000096): View and Edit show one at the editor's right edge with the visible part marked (the
//   panel's editor has none); a click scrolls to the line clicked, a drag moves on; a text near the 50 MiB read limit
//   opens with one and scrolls without stalling. Screenshots in both themes go to $E2E_SHOTS when it is set.
//
// The app starts with alpha and beta (wdio.conf.ts), on a fresh temporary folder per spec.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { clickElement, doubleClick, openContextMenu, refreshFiles } from "../helpers";
import { E2E_PROJECTS, E2E_TMP } from "../paths";

const ALPHA = E2E_PROJECTS[0]!;
const BETA = E2E_PROJECTS[1]!;
const A = "[aria-label='alpha']";
const B = "[aria-label='beta']";
const DIR = "dw-e2e";
const GLOBAL_SETTINGS = join(E2E_TMP, "config/kodare/settings.json");
const row = (scope: string, path: string) =>
  $(`${scope} [role='tree'][aria-label='Files'] [data-path='${path}']`);
/** A document tab in the main window's panel (`scope`) or, without one, in the Documents window. */
const tab = (path: string, scope = "") => $(`${scope} [role='tab'][data-doc-id='${path}']`);
const contents = (title: string, scope = "") =>
  $(`${scope} .cm-content[aria-label='Contents of ${title}']`);

function file(root: string, rel: string, content: string) {
  const path = join(root, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

function openIn(place: "panel" | "window") {
  let settings: Record<string, unknown> = {};
  try {
    settings = JSON.parse(readFileSync(GLOBAL_SETTINGS, "utf8")) as Record<string, unknown>;
  } catch {
    // No settings file yet.
  }
  const documents = (settings.documents ?? {}) as Record<string, unknown>;
  writeFileSync(
    GLOBAL_SETTINGS,
    JSON.stringify({ ...settings, documents: { ...documents, openIn: place } }),
  );
}

/** Sets one key of the global settings file's `section`, as a person (or another program) would. */
function setGlobal(section: string, key: string, value: unknown) {
  const settings = existsSync(GLOBAL_SETTINGS)
    ? (JSON.parse(readFileSync(GLOBAL_SETTINGS, "utf8")) as Record<string, unknown>)
    : {};
  const own = (settings[section] ?? {}) as Record<string, unknown>;
  writeFileSync(
    GLOBAL_SETTINGS,
    JSON.stringify({ ...settings, [section]: { ...own, [key]: value } }),
  );
}

const SHOTS = process.env.E2E_SHOTS;
async function shot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await browser.saveScreenshot(join(SHOTS, `${name}.png`));
}

/** The active editor's scroll position, and its minimap's size and visible-part mark (the current window). */
function minimapState(): Promise<{
  scrollTop: number;
  mapHeight: number;
  boxTop: number;
  boxHeight: number;
} | null> {
  return browser.execute(() => {
    const scroller = document.querySelector<HTMLElement>(".cm-editor .cm-scroller");
    const map = scroller?.querySelector<HTMLElement>(".cm-minimap");
    const box = map?.querySelector<HTMLElement>(".cm-minimap-box");
    if (!scroller || !map || !box) return null;
    return {
      scrollTop: scroller.scrollTop,
      mapHeight: map.getBoundingClientRect().height,
      boxTop: box.offsetTop,
      boxHeight: box.offsetHeight,
    };
  });
}

/** Presses the primary button at `y` px from the minimap's top, moves `dy` and lets go (real pointer events). */
async function pressMinimap(y: number, dy = 0) {
  const map = $(".cm-editor .cm-minimap");
  const size = await map.getSize();
  const at = { x: 0, y: Math.round(y - size.height / 2) };
  await browser
    .action("pointer")
    .move({ origin: map, ...at })
    .down({ button: 0 })
    .move({ origin: map, x: at.x, y: at.y + dy, duration: 100 })
    .up({ button: 0 })
    .perform();
}

async function handles(n: number, what: string) {
  await browser.waitUntil(async () => (await browser.getWindowHandles()).length === n, {
    timeout: 10_000,
    timeoutMsg: what,
  });
}

/** Types `text` at the end of the active document of `scope` (Edit mode). */
async function typeAtEnd(title: string, text: string, scope = "") {
  await $(`${scope} .documents__modes`).$("button=Edit").click();
  const content = contents(title, scope);
  await content.waitForExist({ timeout: 5_000 });
  await content.click();
  await browser.keys(["Control", "End"]);
  for (const ch of text) await browser.keys([ch]);
}

/** The Documents window's terminal pane, its folder in the header, and its suggestion. */
const TERMINAL = "[data-testid='documents-terminal']";
const terminalDir = () => $(`${TERMINAL} .terminal__dir`).getProperty("textContent");
const offer = () => $(`${TERMINAL} [aria-label="The document's folder"]`);

/** Waits until the terminal's header names a folder ending in `end` (the status poller reads it every second). */
async function terminalIn(end: string, what: string) {
  await browser.waitUntil(async () => String(await terminalDir()).endsWith(end), {
    timeout: 15_000,
    timeoutMsg: `${what}: the terminal is in ${String(await terminalDir())}`,
  });
}

/** Types `text` into the Documents window's terminal, one key per action (see m2.e2e.ts). */
async function typeInTerminal(text: string, enter = true) {
  await $(`${TERMINAL} .terminal__xterm`).click();
  for (const ch of text) await browser.keys([ch]);
  if (enter) await browser.keys(["Enter"]);
}

/** Processes whose working directory is `dir` (the shells of a closed window must be gone). */
function processesIn(dir: string): string[] {
  return readdirSync("/proc").filter((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      return readlinkSync(`/proc/${pid}/cwd`) === dir;
    } catch {
      return false;
    }
  });
}

/** Asks the window to close as its title bar's × does (the same `CloseRequested` path). */
async function requestWindowClose() {
  await browser.execute(() => {
    void (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__
      .invoke("documents_window_close", { jobsConfirmed: false })
      .catch(() => undefined);
  });
}

describe("TASK-000090 the Documents window", () => {
  let main = "";
  let docs = "";

  before(async () => {
    file(BETA, `${DIR}/one.txt`, "one\n");
    file(BETA, `${DIR}/two.txt`, "two\n");
    file(ALPHA, `${DIR}/alpha.txt`, "alpha\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await $(`.project${B}:not([hidden])`).waitForExist({ timeout: 10_000 });
    main = await browser.getWindowHandle();
  });

  after(async () => {
    openIn("panel");
    rmSync(join(BETA, DIR), { recursive: true, force: true });
    rmSync(join(ALPHA, DIR), { recursive: true, force: true });
  });

  it("the panel's button opens the window on the active project", async () => {
    await clickElement($(`${B} button[aria-label='Open the Documents window']`));
    await handles(2, "the Documents window did not open");
    docs = (await browser.getWindowHandles()).find((h) => h !== main)!;
    await browser.switchToWindow(docs);
    await expect($("[data-testid='documents-window-project']")).toHaveText("beta", {
      wait: 10_000,
    });
    await expect($("button[aria-label='New file']")).toExist();
    await browser.switchToWindow(main);
  });

  it("with the setting on the window, an Explorer file opens there, is edited and saved", async () => {
    openIn("window");
    await browser.pause(1_000);
    await refreshFiles(B);
    await row(B, DIR).waitForExist({ timeout: 10_000 });
    await row(B, DIR).click();
    await row(B, `${DIR}/one.txt`).waitForExist({ timeout: 5_000 });
    await doubleClick(row(B, `${DIR}/one.txt`));
    await browser.switchToWindow(docs);
    await expect(tab(`${DIR}/one.txt`)).toHaveAttribute("aria-selected", "true", { wait: 10_000 });
    await browser.switchToWindow(main);
    // Not in the panel: one place at a time.
    await expect(tab(`${DIR}/one.txt`, B)).not.toExist();
    await browser.switchToWindow(docs);
    await typeAtEnd("one.txt", "saved");
    await browser.keys(["Control", "s"]);
    await browser.waitUntil(
      () => readFileSync(join(BETA, DIR, "one.txt"), "utf8") === "one\nsaved",
      { timeout: 5_000, timeoutMsg: "Ctrl+S in the window did not save" },
    );
  });

  it("Move to panel takes the unsaved changes along, and Move to window brings them back", async () => {
    await contents("one.txt").click();
    for (const ch of " draft") await browser.keys([ch]);
    await openContextMenu(tab(`${DIR}/one.txt`));
    await $("[role='menu']").$("[role='menuitem']=Move to panel").click();
    await expect(tab(`${DIR}/one.txt`)).not.toExist({ wait: 5_000 });
    await browser.switchToWindow(main);
    await expect(tab(`${DIR}/one.txt`, B)).toHaveAttribute(
      "aria-label",
      expect.stringContaining("unsaved changes"),
      { wait: 5_000 },
    );
    await expect(contents("one.txt", B)).toHaveText(expect.stringContaining("saved draft"), {
      wait: 5_000,
    });
    // Nothing written on the way.
    expect(readFileSync(join(BETA, DIR, "one.txt"), "utf8")).toBe("one\nsaved");
    await openContextMenu(tab(`${DIR}/one.txt`, B));
    await $("[role='menu']").$("[role='menuitem']=Move to window").click();
    await expect(tab(`${DIR}/one.txt`, B)).not.toExist({ wait: 5_000 });
    await browser.switchToWindow(docs);
    await expect(tab(`${DIR}/one.txt`)).toHaveAttribute(
      "aria-label",
      expect.stringContaining("unsaved changes"),
      { wait: 5_000 },
    );
  });

  it("follows the active project tab: another project shows its own tabs, and back", async () => {
    await browser.switchToWindow(main);
    await $(`.tab__label[title='${ALPHA}']`).click();
    await $(`.project${A}:not([hidden])`).waitForExist({ timeout: 10_000 });
    await browser.switchToWindow(docs);
    await expect($("[data-testid='documents-window-project']")).toHaveText("alpha", {
      wait: 5_000,
    });
    await expect(tab(`${DIR}/one.txt`)).not.toExist();
    await browser.switchToWindow(main);
    await refreshFiles(A);
    await row(A, DIR).waitForExist({ timeout: 10_000 });
    await row(A, DIR).click();
    await row(A, `${DIR}/alpha.txt`).waitForExist({ timeout: 5_000 });
    await doubleClick(row(A, `${DIR}/alpha.txt`));
    await browser.switchToWindow(docs);
    await expect(tab(`${DIR}/alpha.txt`)).toExist({ wait: 10_000 });
    await browser.switchToWindow(main);
    await $(`.tab__label[title='${BETA}']`).click();
    await browser.switchToWindow(docs);
    await expect($("[data-testid='documents-window-project']")).toHaveText("beta", {
      wait: 5_000,
    });
    await expect(tab(`${DIR}/one.txt`)).toExist();
    await expect(tab(`${DIR}/alpha.txt`)).not.toExist();
  });

  it("its editor has a minimap: the visible part marked, a click and a drag scroll; the panel's has none (TASK-000096)", async () => {
    const code = Array.from(
      { length: 3_000 },
      (_, i) => `export const value${i} = compute(${i}, "text ${i}"); // line ${i}`,
    ).join("\n");
    file(BETA, `${DIR}/long.ts`, `${code}\n`);
    await browser.switchToWindow(main);
    await refreshFiles(B);
    await row(B, `${DIR}/long.ts`).waitForExist({ timeout: 10_000 });
    await doubleClick(row(B, `${DIR}/long.ts`));
    await browser.switchToWindow(docs);
    await expect(tab(`${DIR}/long.ts`)).toHaveAttribute("aria-selected", "true", { wait: 10_000 });
    await $(".cm-editor .cm-minimap").waitForDisplayed({ timeout: 10_000 });
    let state = await minimapState();
    expect(state).not.toBeNull();
    expect(state!.scrollTop).toBe(0);
    expect(state!.boxTop).toBe(0);
    expect(state!.boxHeight).toBeGreaterThan(8);
    await shot("minimap-dark");
    // A click low in the minimap brings that part of the text into view.
    await pressMinimap(state!.mapHeight - 20);
    await browser.waitUntil(async () => ((await minimapState())?.scrollTop ?? 0) > 1_000, {
      timeout: 5_000,
      timeoutMsg: "a click in the minimap did not scroll",
    });
    // A drag of the visible part's mark upwards scrolls back up.
    state = (await minimapState())!;
    const before = state.scrollTop;
    await pressMinimap(state.boxTop + state.boxHeight / 2, -60);
    await browser.waitUntil(async () => ((await minimapState())?.scrollTop ?? 0) < before - 500, {
      timeout: 5_000,
      timeoutMsg: "a drag in the minimap did not scroll",
    });
    // In Edit too, and the theme's colours follow a switch.
    await $(".documents__modes").$("button=Edit").click();
    await expect($(".cm-editor .cm-minimap")).toBeDisplayed();
    setGlobal("appearance", "theme", "light");
    await browser.waitUntil(
      async () => (await browser.execute(() => document.documentElement.dataset.theme)) === "light",
      { timeout: 10_000, timeoutMsg: "the window did not turn light" },
    );
    await browser.pause(300);
    await shot("minimap-light");
    setGlobal("appearance", "theme", "dark");
    // The setting turns it off at once.
    setGlobal("documents", "minimap", false);
    await expect($(".cm-editor .cm-minimap")).not.toExist({ wait: 10_000 });
    setGlobal("documents", "minimap", true);
    await expect($(".cm-editor .cm-minimap")).toExist({ wait: 10_000 });
    // The main window's panel has none.
    await openContextMenu(tab(`${DIR}/long.ts`));
    await $("[role='menu']").$("[role='menuitem']=Move to panel").click();
    await browser.switchToWindow(main);
    await expect(contents("long.ts", B)).toExist({ wait: 5_000 });
    await expect($(`${B} .cm-minimap`)).not.toExist();
    await contents("long.ts", B).click();
    await browser.keys(["Control", "w"]);
    await expect(tab(`${DIR}/long.ts`, B)).not.toExist({ wait: 5_000 });
  });

  it("a text near the 50 MiB read limit opens with a minimap and scrolls without stalling (TASK-000096)", async () => {
    const line =
      "2026-12-03 08:00:00 INFO a log line of some length that repeats itself 0123456789\n";
    file(BETA, `${DIR}/big.txt`, line.repeat(Math.floor((45 * 1024 * 1024) / line.length)));
    await browser.switchToWindow(main);
    await refreshFiles(B);
    await row(B, `${DIR}/big.txt`).waitForExist({ timeout: 10_000 });
    await doubleClick(row(B, `${DIR}/big.txt`));
    await browser.switchToWindow(docs);
    await expect(tab(`${DIR}/big.txt`)).toHaveAttribute("aria-selected", "true", { wait: 30_000 });
    await $(".cm-editor .cm-minimap").waitForDisplayed({ timeout: 60_000 });
    // Scrolled to the middle and to the end: the next frames (the minimap's drawing among them) come at once.
    const frames = await browser.execute(async () => {
      const scroller = document.querySelector<HTMLElement>(".cm-editor .cm-scroller")!;
      const times: number[] = [];
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      for (const share of [0.5, 1, 0.25]) {
        const start = performance.now();
        scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * share;
        await frame();
        await frame();
        times.push(performance.now() - start);
      }
      return times;
    });
    expect(Math.max(...frames)).toBeLessThan(1_000);
    const state = (await minimapState())!;
    await pressMinimap(10);
    await browser.waitUntil(
      async () => ((await minimapState())?.scrollTop ?? 0) < state.scrollTop,
      {
        timeout: 5_000,
        timeoutMsg: "a click in the minimap of a large text did not scroll",
      },
    );
    await shot("minimap-large");
    await contents("big.txt").click();
    await browser.keys(["Control", "w"]);
    await expect(tab(`${DIR}/big.txt`)).not.toExist({ wait: 10_000 });
    rmSync(join(BETA, DIR, "big.txt"), { force: true });
  });

  it("its terminal starts in the document's folder, follows the next one, and offers it while a command runs", async () => {
    file(BETA, `${DIR}/sub/three.txt`, "three\n");
    await browser.switchToWindow(docs);
    await tab(`${DIR}/one.txt`).click();
    const toggle = $("button.documents-window__terminal-toggle");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await $(`${TERMINAL} .terminal__xterm`).waitForDisplayed({ timeout: 10_000 });
    await terminalIn(`beta/${DIR}`, "the shell did not start in the document's folder");
    // Another document's folder: the shell follows at its idle prompt.
    await browser.switchToWindow(main);
    await refreshFiles(B);
    await row(B, `${DIR}/sub`).waitForExist({ timeout: 10_000 });
    await row(B, `${DIR}/sub`).click();
    await row(B, `${DIR}/sub/three.txt`).waitForExist({ timeout: 5_000 });
    await doubleClick(row(B, `${DIR}/sub/three.txt`));
    await browser.switchToWindow(docs);
    await expect(tab(`${DIR}/sub/three.txt`)).toHaveAttribute("aria-selected", "true", {
      wait: 10_000,
    });
    await terminalIn(`beta/${DIR}/sub`, "the shell did not follow the document");
    // A command runs: nothing is typed into it; the folder is offered instead.
    await typeInTerminal("sleep 60");
    await browser.pause(1_000);
    await tab(`${DIR}/one.txt`).click();
    await expect(offer()).toHaveText(expect.stringContaining(`The document is in ${DIR}.`), {
      wait: 10_000,
    });
    expect(String(await terminalDir())).toMatch(new RegExp(`beta/${DIR}/sub$`));
    // The command ends (Ctrl+C); the click types the cd.
    await $(`${TERMINAL} .terminal__xterm`).click();
    await browser.keys(["Control", "c"]);
    await browser.pause(500);
    await offer().$("button=Go there").click();
    await terminalIn(`beta/${DIR}`, "the offered folder was not typed");
    await expect(offer()).not.toExist({ wait: 5_000 });
    // Ctrl+J hides the pane (the shell goes on running), the button shows it again.
    await $(`${TERMINAL} .terminal__xterm`).click();
    await browser.keys(["Control", "j"]);
    await expect(toggle).toHaveAttribute("aria-pressed", "false", { wait: 5_000 });
    await expect($(TERMINAL)).not.toBeDisplayed();
    await toggle.click();
    await expect($(TERMINAL)).toBeDisplayed();
    expect(String(await terminalDir())).toMatch(new RegExp(`beta/${DIR}$`));
  });

  it("closing the window with unsaved changes asks: Cancel keeps it, Save saves and closes", async () => {
    await requestWindowClose();
    const question = $("[role='alertdialog']");
    await expect(question).toHaveText(expect.stringContaining("Save the changes to one.txt?"), {
      wait: 5_000,
    });
    await question.$("button=Cancel").click();
    await expect(question).not.toExist({ wait: 5_000 });
    expect((await browser.getWindowHandles()).length).toBe(2);
    await requestWindowClose();
    await expect(question).toHaveText(expect.stringContaining("Save the changes to one.txt?"), {
      wait: 5_000,
    });
    try {
      await question.$("button=Save").click();
    } catch (e) {
      // The window can be gone before the click's answer arrives.
      if (!/no such window/i.test(String(e))) throw e;
    }
    await handles(1, "the Documents window did not close after Save");
    await browser.switchToWindow(main);
    expect(readFileSync(join(BETA, DIR, "one.txt"), "utf8")).toBe("one\nsaved draft");
  });

  it("closing a project takes the window's unsaved documents back to the panel, where it asks", async () => {
    // Opened again with the button; the setting still sends a file opened from the Explorer there.
    await clickElement($(`${B} button[aria-label='Open the Documents window']`));
    await handles(2, "the Documents window did not open again");
    docs = (await browser.getWindowHandles()).find((h) => h !== main)!;
    await browser.switchToWindow(docs);
    await $("[data-testid='documents-window-project']").waitForExist({ timeout: 10_000 });
    await browser.switchToWindow(main);
    await doubleClick(row(B, `${DIR}/two.txt`));
    await browser.switchToWindow(docs);
    await expect(tab(`${DIR}/two.txt`)).toExist({ wait: 10_000 });
    await typeAtEnd("two.txt", "kept");
    await browser.switchToWindow(main);
    // Close beta's project tab: the question names the window's document, now in the panel.
    await clickElement($("button[aria-label='Close beta']"));
    const question = $("[role='alertdialog']");
    await expect(question).toHaveText(
      expect.stringContaining("Save changes before closing beta?"),
      {
        wait: 10_000,
      },
    );
    await expect(question).toHaveText(expect.stringContaining("two.txt"));
    await expect(tab(`${DIR}/two.txt`, B)).toExist();
    await question.$("button=Cancel").click();
    // Cancelled: the project stays, the document with its unsaved text in the panel.
    await expect(tab(`${DIR}/two.txt`, B)).toHaveAttribute(
      "aria-label",
      expect.stringContaining("unsaved changes"),
    );
    // Saved from the panel, closed; the window closes without a question.
    await tab(`${DIR}/two.txt`, B).click();
    await contents("two.txt", B).click();
    await browser.keys(["Control", "s"]);
    await browser.waitUntil(
      () => readFileSync(join(BETA, DIR, "two.txt"), "utf8") === "two\nkept",
      { timeout: 5_000, timeoutMsg: "the moved-back document was not saved" },
    );
    await browser.switchToWindow(docs);
    await requestWindowClose();
    await handles(1, "the Documents window did not close");
    await browser.switchToWindow(main);
  });

  it("its terminal is shown again when the window reopens; a running command is asked about; it ends with the window", async () => {
    await browser.switchToWindow(main);
    await $(`.tab__label[title='${ALPHA}']`).click();
    await $(`.project${A}:not([hidden])`).waitForExist({ timeout: 10_000 });
    await clickElement($(`${A} button[aria-label='Open the Documents window']`));
    await handles(2, "the Documents window did not open again");
    docs = (await browser.getWindowHandles()).find((h) => h !== main)!;
    await browser.switchToWindow(docs);
    // Remembered: shown at once, in the project folder (no document open here yet).
    await expect($("button.documents-window__terminal-toggle")).toHaveAttribute(
      "aria-pressed",
      "true",
      { wait: 10_000 },
    );
    await terminalIn("alpha", "the shell did not start in the project folder");
    mkdirSync(join(ALPHA, DIR, "deep"), { recursive: true });
    await typeInTerminal(`cd ${DIR}/deep`);
    await terminalIn(`alpha/${DIR}/deep`, "the typed cd did not reach the shell");
    const shell = join(ALPHA, DIR, "deep");
    expect(processesIn(shell).length).toBeGreaterThan(0);
    // TASK-000117: a command runs there.
    await typeInTerminal("sleep 300");
    await browser.waitUntil(
      () =>
        processesIn(shell).some((pid) => {
          try {
            return readFileSync(`/proc/${pid}/comm`, "utf8").trim() === "sleep";
          } catch {
            return false;
          }
        }),
      { timeout: 10_000, timeoutMsg: "the command did not start" },
    );
    const question = $("[role='alertdialog']");
    // Closing the project in the main window lists it with the running jobs; Cancel keeps everything.
    await browser.switchToWindow(main);
    await clickElement($("button[aria-label='Close alpha']"));
    await expect(question).toHaveText(
      expect.stringContaining("Close alpha and end running jobs?"),
      { wait: 10_000 },
    );
    await expect(question).toHaveText(
      expect.stringContaining("Documents window terminal (a running program)"),
    );
    await question.$("button=Cancel").click();
    await expect(question).not.toExist({ wait: 5_000 });
    await expect($(`.project${A}`)).toExist();
    // Closing the window asks the same question; Cancel keeps it open and the command running.
    await browser.switchToWindow(docs);
    await requestWindowClose();
    await expect(question).toHaveText(
      expect.stringContaining("Close the Documents window and end running jobs?"),
      { wait: 10_000 },
    );
    await expect(question).toHaveText(
      expect.stringContaining("Documents window terminal (a running program)"),
    );
    await question.$("button=Cancel").click();
    await expect(question).not.toExist({ wait: 5_000 });
    expect((await browser.getWindowHandles()).length).toBe(2);
    expect(processesIn(shell).length).toBeGreaterThan(0);
    // Close anyway: the window closes and the command ends with its shell.
    await requestWindowClose();
    await expect(question).toHaveText(
      expect.stringContaining("Close the Documents window and end running jobs?"),
      { wait: 10_000 },
    );
    try {
      await question.$("button=Close anyway").click();
    } catch (e) {
      // The window can be gone before the click's answer arrives.
      if (!/no such window/i.test(String(e))) throw e;
    }
    await handles(1, "the Documents window did not close");
    await browser.switchToWindow(main);
    // No leftover shell.
    await browser.waitUntil(() => processesIn(shell).length === 0, {
      timeout: 10_000,
      timeoutMsg: `processes still in ${shell}: ${processesIn(shell).join(", ")}`,
    });
  });
});
