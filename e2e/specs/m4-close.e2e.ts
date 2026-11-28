// M4 close flows (T-M4-06): closing a project with unsaved documents (an untitled one included) and a running job.
//
// The app starts with alpha and beta (wdio.conf.ts); this spec closes beta, so it runs in its own session.
// Window close (AC-M4-09, -10, -12): deleting a WebDriver session terminates the app instead of closing its window, so
// the window's questions are covered by unit tests (bootstrap, closeFlow) and the backend's handshake by
// src-tauri/tests/window.rs; closing the real window is a manual check.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refreshFiles } from "../helpers";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const question = () => $("[role='alertdialog']");
const items = async () =>
  (
    await question()
      .$$("li")
      .map((li) => li.getProperty("textContent"))
  ).map(String);

async function typeInto(selector: string, text: string) {
  await $(selector).click();
  for (const ch of text) await browser.keys([ch]);
}

describe("M4 close flows", () => {
  before(async () => {
    mkdirSync(join(BETA, "m4c"), { recursive: true });
    writeFileSync(join(BETA, "m4c/a.txt"), "one\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await refreshFiles(B);
    await $(`${B} [role='tree'][aria-label='Files'] [data-path='m4c']`).click();
    await $(`${B} [role='tree'][aria-label='Files'] [data-path='m4c/a.txt']`).click();
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await $(`${B} .cm-content[aria-label='Contents of a.txt']`).click();
    await browser.keys(["Control", "End"]);
    for (const ch of "mine") await browser.keys([ch]);
    await browser.keys(["Control", "n"]);
    await typeInto(`${B} .cm-content[aria-label='Contents of Untitled-1']`, "fresh");
  });

  it("closing a project with unsaved documents asks once, untitled included; Cancel keeps everything (AC-M4-11)", async () => {
    await $("button[aria-label='Close beta']").click();
    await question().waitForExist({ timeout: 5_000 });
    await expect(question()).toHaveText(
      expect.stringContaining("Save changes before closing beta?"),
    );
    expect(await items()).toEqual(["a.txt", "Untitled-1"]);
    await question().$("button=Cancel").click();
    await expect(question()).not.toExist();
    await expect($("button[aria-label='Close beta']")).toExist();
    expect(readFileSync(join(BETA, "m4c/a.txt"), "utf8")).toBe("one\n");
  });

  it("a running job is asked about after the documents; Cancel keeps it running (AC-M4-10, -11)", async () => {
    await typeInto(`${B} [data-terminal-role='personal'] .terminal__xterm`, "sleep 60");
    await browser.keys(["Enter"]);
    await browser.pause(1_500); // the job is seen by the next status check
    await $("button[aria-label='Close beta']").click();
    await question().waitForExist({ timeout: 5_000 });
    await question().$("button=Discard").click();
    await browser.waitUntil(
      async () =>
        (await question().isExisting()) &&
        (await question().getText()).includes("end running jobs"),
      { timeout: 5_000, timeoutMsg: "no running-jobs question" },
    );
    expect(await items()).toEqual(["Personal terminal (a running program)"]);
    await question().$("button=Cancel").click();
    await expect($("button[aria-label='Close beta']")).toExist();
  });

  it("Save all saves the file and asks where to save the untitled one; Close anyway closes the project (AC-M4-09, -11)", async () => {
    await $("button[aria-label='Close beta']").click();
    await question().waitForExist({ timeout: 5_000 });
    await question().$("button=Save all").click();
    const name = $(`${B} [role='dialog'] input`);
    await name.waitForExist({ timeout: 5_000 });
    for (const ch of "m4c-fresh.txt") await browser.keys([ch]);
    await browser.keys(["Enter"]);
    await browser.waitUntil(
      async () =>
        (await question().isExisting()) &&
        (await question().getText()).includes("end running jobs"),
      { timeout: 5_000, timeoutMsg: "no running-jobs question after saving" },
    );
    expect(readFileSync(join(BETA, "m4c/a.txt"), "utf8")).toBe("one\nmine");
    await question().$("button=Close anyway").click();
    await $("button[aria-label='Close beta']").waitForExist({ timeout: 5_000, reverse: true });
    // Saved where the dialog proposed (the folder last selected in the Explorer).
    expect(
      existsSync(join(BETA, "m4c/m4c-fresh.txt")) || existsSync(join(BETA, "m4c-fresh.txt")),
    ).toBe(true);
  });
});
