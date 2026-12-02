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
//
// The app starts with alpha and beta (wdio.conf.ts), on a fresh temporary folder per spec.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** Asks the window to close as its title bar's × does (the same `CloseRequested` path). */
async function requestWindowClose() {
  await browser.execute(() => {
    void (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__
      .invoke("documents_window_close")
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
});
