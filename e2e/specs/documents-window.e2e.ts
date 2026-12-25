// The Documents window: the panel's tabs and editor in a window of their own. Its unsaved text must
// survive every way out of it.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  clickElement,
  closeAsTheUserDoes,
  doubleClick,
  openContextMenu,
  refreshFiles,
  secondWindow,
  setGlobal,
  typeKeys,
  webPids,
  windows,
  writeIn,
} from "../helpers";
import { E2E_APP_OUTPUT, E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const DIR = "dw-e2e";
const row = (scope: string, path: string) =>
  $(`${scope} [role='tree'][aria-label='Files'] [data-path='${path}']`);
/** In the main window's panel (`scope`), or in the Documents window without one. */
const tab = (path: string, scope = "") => $(`${scope} [role='tab'][data-doc-id='${path}']`);
const contents = (title: string, scope = "") =>
  $(`${scope} .cm-content[aria-label='Contents of ${title}']`);

/** In Edit mode. */
async function typeAtEnd(title: string, text: string, scope = "") {
  await $(`${scope} .documents__modes`).$("button=Edit").click();
  const content = contents(title, scope);
  await content.waitForExist({ timeout: 5_000 });
  await content.click();
  await browser.keys(["Control", "End"]);
  await typeKeys(text);
}

/** The same `CloseRequested` path as its title bar's ×. */
async function requestWindowClose() {
  await browser.execute(() => {
    void (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__
      .invoke("documents_window_close", {})
      .catch(() => undefined);
  });
}

describe("the Documents window", () => {
  let main = "";
  let docs = "";
  let mainPids: number[] = [];

  before(async () => {
    mainPids = webPids();
    writeIn(BETA, `${DIR}/one.txt`, "one\n");
    writeIn(BETA, `${DIR}/two.txt`, "two\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await $(`.project${B}:not([hidden])`).waitForExist({ timeout: 10_000 });
    main = await browser.getWindowHandle();
    await clickElement($(`${B} button[aria-label='Open the Documents window']`));
    docs = await secondWindow(main, "the Documents window did not open");
    await browser.switchToWindow(docs);
    await expect($("[data-testid='documents-window-project']")).toHaveText("beta", {
      wait: 10_000,
    });
    await browser.switchToWindow(main);
  });

  after(async () => {
    rmSync(join(BETA, DIR), { recursive: true, force: true });
  });

  it("with the window open, an Explorer file opens there, is edited and saved", async () => {
    await refreshFiles(B);
    await row(B, DIR).waitForExist({ timeout: 10_000 });
    await row(B, DIR).click();
    await row(B, `${DIR}/one.txt`).waitForExist({ timeout: 5_000 });
    await doubleClick(row(B, `${DIR}/one.txt`));
    await browser.switchToWindow(docs);
    await expect(tab(`${DIR}/one.txt`)).toHaveAttribute("aria-selected", "true", { wait: 10_000 });
    await browser.switchToWindow(main);
    // One place at a time.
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
    await typeKeys(" draft");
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

  it("closing the window with unsaved changes and drafts off asks: Cancel keeps it, Save saves and closes", async () => {
    setGlobal("documents", "keepDrafts", false);
    // The window reads it with the watcher's next batch, which nothing on the page shows.
    await browser.pause(2_000);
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
    await windows(1, "the Documents window did not close after Save");
    await browser.switchToWindow(main);
    expect(readFileSync(join(BETA, DIR, "one.txt"), "utf8")).toBe("one\nsaved draft");
  });

  it("closing it while its page hangs asks natively; a page that comes back takes care of its text", async () => {
    setGlobal("documents", "keepDrafts", true);
    await browser.pause(2_000);
    await clickElement($(`${B} button[aria-label='Open the Documents window']`));
    docs = await secondWindow(main, "the Documents window did not open again");
    await browser.switchToWindow(docs);
    await $("[data-testid='documents-window-project']").waitForExist({ timeout: 10_000 });
    await browser.switchToWindow(main);
    await doubleClick(row(B, `${DIR}/one.txt`));
    await browser.switchToWindow(docs);
    await expect(tab(`${DIR}/one.txt`)).toExist({ wait: 10_000 });
    await typeAtEnd("one.txt", " hung");
    await expect(tab(`${DIR}/one.txt`)).toHaveAttribute(
      "aria-label",
      expect.stringContaining("unsaved changes"),
    );
    const stopped = webPids().filter((pid) => !mainPids.includes(pid));
    expect(stopped.length).toBeGreaterThan(0);
    for (const pid of stopped) process.kill(pid, "SIGSTOP");
    try {
      closeAsTheUserDoes("Documents — beta — Kodare");
      // No WebDriver command until the page runs again.
      const asked = () =>
        readFileSync(E2E_APP_OUTPUT, "utf8").includes("does not respond to the close question");
      const until = Date.now() + 15_000;
      while (!asked() && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
      expect(asked()).toBe(true);
      closeAsTheUserDoes("Window not responding");
    } finally {
      for (const pid of stopped) process.kill(pid, "SIGCONT");
    }
    await windows(1, "the Documents window did not close after its page came back");
    await browser.switchToWindow(main);
    await expect(contents("one.txt", B)).toHaveText(expect.stringContaining("draft hung"), {
      wait: 5_000,
    });
    await contents("one.txt", B).click();
    await browser.keys(["Control", "s"]);
    await browser.waitUntil(
      () => readFileSync(join(BETA, DIR, "one.txt"), "utf8") === "one\nsaved draft hung",
      { timeout: 5_000, timeoutMsg: "the document that came back was not saved" },
    );
  });

  it("closing a project takes the window's unsaved documents back to the panel, where it asks", async () => {
    // While it is open, a file opened from the Explorer goes there.
    await clickElement($(`${B} button[aria-label='Open the Documents window']`));
    docs = await secondWindow(main, "the Documents window did not open again");
    await browser.switchToWindow(docs);
    await $("[data-testid='documents-window-project']").waitForExist({ timeout: 10_000 });
    await browser.switchToWindow(main);
    await doubleClick(row(B, `${DIR}/two.txt`));
    await browser.switchToWindow(docs);
    await expect(tab(`${DIR}/two.txt`)).toExist({ wait: 10_000 });
    await typeAtEnd("two.txt", "kept");
    await browser.switchToWindow(main);
    // The question names the window's document, now in the panel.
    await clickElement($("button[aria-label='Close beta']"));
    const question = $("[role='alertdialog']");
    await expect(question).toHaveText(
      expect.stringContaining("Save the changes before closing beta?"),
      {
        wait: 10_000,
      },
    );
    await expect(question).toHaveText(expect.stringContaining("two.txt"));
    await expect(tab(`${DIR}/two.txt`, B)).toExist();
    await question.$("button=Cancel").click();
    // Cancelled: the document is in the panel with its unsaved text.
    await expect(tab(`${DIR}/two.txt`, B)).toHaveAttribute(
      "aria-label",
      expect.stringContaining("unsaved changes"),
    );
    // The window then closes without a question.
    await tab(`${DIR}/two.txt`, B).click();
    await contents("two.txt", B).click();
    await browser.keys(["Control", "s"]);
    await browser.waitUntil(
      () => readFileSync(join(BETA, DIR, "two.txt"), "utf8") === "two\nkept",
      { timeout: 5_000, timeoutMsg: "the moved-back document was not saved" },
    );
    await browser.switchToWindow(docs);
    await requestWindowClose();
    await windows(1, "the Documents window did not close");
    await browser.switchToWindow(main);
  });
});
