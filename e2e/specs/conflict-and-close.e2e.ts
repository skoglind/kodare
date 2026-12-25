// A file that another program changes, and a project closed with unsaved text. The last test closes beta.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { refreshFiles, row, typeKeys, waitForJob, writeIn } from "../helpers";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";

const file = (rel: string, content = "") => writeIn(BETA, rel, content);

const question = () => $("[role='alertdialog']");
const items = async () =>
  (
    await question()
      .$$("li")
      .map((li) => li.getProperty("textContent"))
  ).map(String);

async function typeInto(selector: string, text: string) {
  await $(selector).click();
  await typeKeys(text);
}

describe("a file changed on disk", () => {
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

  it("file sync: a clean document reloads, edits meet a conflict, the own save is quiet, a deletion is shown", async () => {
    file("m4/sync.txt", "one\n");
    await row("m4/sync.txt").waitForExist({ timeout: 2_000 });
    await row("m4/sync.txt").click();
    const content = $(`${B} .cm-content[aria-label='Contents of sync.txt']`);
    await content.waitForExist({ timeout: 5_000 });
    // Reloaded in place, with the indication.
    file("m4/sync.txt", "one\ntwo\n");
    await browser.waitUntil(async () => (await content.getText()).includes("two"), {
      timeout: 2_000,
      timeoutMsg: "the clean document did not reload",
    });
    await expect($(`${B} .documents__sync--info`)).toHaveText("Reloaded from disk");
    // A conflict.
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await content.click();
    await browser.keys(["End"]);
    await typeKeys("mine");
    file("m4/sync.txt", "theirs, a longer line\n");
    const banner = $(`${B} .documents__sync--warning`);
    await banner.waitForExist({ timeout: 2_000 });
    await expect(banner).toHaveText(
      expect.stringContaining("changed on disk, and you have unsaved changes"),
    );
    await banner.$("button=Discard mine…").click();
    await $("[role='alertdialog']").$("button=Discard mine").click();
    await browser.waitUntil(async () => (await content.getText()).includes("theirs"), {
      timeout: 2_000,
      timeoutMsg: "the disk version was not loaded",
    });
    // The app's own save: no conflict and no reload.
    const info = $(`${B} .documents__sync--info`);
    await info.waitForExist({ timeout: 3_000, reverse: true }); // the discard's indication is over
    await content.click();
    await typeKeys("!");
    await browser.keys(["Control", "s"]);
    // A save syncs the disk, which takes seconds on a busy one, and Save does nothing meanwhile.
    await expect(
      $(`${B} [role='tab'][data-doc-id='m4/sync.txt'][aria-label$='unsaved changes']`),
    ).not.toExist({ wait: 15_000 });
    await browser.pause(800);
    await expect($(`${B} .documents__sync--warning`)).not.toExist();
    await expect(info).not.toExist();
    // Save would recreate it.
    rmSync(join(BETA, "m4/sync.txt"));
    await banner.waitForExist({ timeout: 2_000 });
    await expect(banner).toHaveText(expect.stringContaining("was deleted on disk"));
    await banner.$("button=Save (recreate)").click();
    await browser.waitUntil(() => existsSync(join(BETA, "m4/sync.txt")), {
      timeout: 15_000,
      timeoutMsg: "Save did not recreate the file",
    });
  });
});

describe("close flows", () => {
  before(async () => {
    file("m4c/a.txt", "one\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await refreshFiles(B);
    await $(`${B} [role='tree'][aria-label='Files'] [data-path='m4c']`).click();
    await $(`${B} [role='tree'][aria-label='Files'] [data-path='m4c/a.txt']`).click();
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await $(`${B} .cm-content[aria-label='Contents of a.txt']`).click();
    await browser.keys(["Control", "End"]);
    await typeKeys("mine");
    await browser.keys(["Control", "n"]);
    await typeInto(`${B} .cm-content[aria-label='Contents of Untitled-1']`, "fresh");
  });

  it("closing a project with unsaved documents asks once, untitled included; Cancel keeps everything", async () => {
    await $("button[aria-label='Close beta']").click();
    await question().waitForExist({ timeout: 5_000 });
    await expect(question()).toHaveText(
      expect.stringContaining("Save the changes before closing beta?"),
    );
    expect(await items()).toEqual(["a.txt", "Untitled-1"]);
    await question().$("button=Cancel").click();
    await expect(question()).not.toExist();
    await expect($("button[aria-label='Close beta']")).toExist();
    expect(readFileSync(join(BETA, "m4c/a.txt"), "utf8")).toBe("one\n");
  });

  it("Save all saves the file and asks where to save the untitled one; Close anyway closes the project", async () => {
    // Not the length of another spec's: its terminals may still run in the service.
    await typeInto(`${B} [data-terminal-role='personal'] .terminal__xterm`, "sleep 61");
    await browser.keys(["Enter"]);
    await waitForJob("sleep 61"); // the close asks for the jobs itself
    await $("button[aria-label='Close beta']").click();
    await question().waitForExist({ timeout: 5_000 });
    await question().$("button=Save all").click();
    const name = $(`${B} [role='dialog'] .save__name input`);
    await name.waitForExist({ timeout: 5_000 });
    await typeKeys("m4c-fresh.txt");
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
    // The folder last selected in the Explorer.
    const saved = ["m4c/m4c-fresh.txt", "m4c-fresh.txt"].map((p) => join(BETA, p));
    expect(saved.filter(existsSync).map((p) => readFileSync(p, "utf8"))).toEqual(["fresh"]);
  });
});
