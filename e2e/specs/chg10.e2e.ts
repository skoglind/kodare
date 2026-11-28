// T-CHG-10 end-to-end: writing in the Markdown preview of the real app (WebKitGTK contenteditable), a task box, and
// Ctrl+S; the table and the untouched lines stay as written.
//
// The app starts with alpha and beta (wdio.conf.ts), on a fresh temporary folder per spec.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const SOURCE = "# Notes\n\nfirst line\n\n* [ ] todo\n\n|a|b|\n|-|-|\n|1|2|\n";

describe("T-CHG-10 writing in the Markdown preview", () => {
  before(async () => {
    writeFileSync(join(BETA, "notes.md"), SOURCE);
    await $(`.tab__label[title='${BETA}']`).click();
  });

  it("text typed in the preview and a task box are saved with Ctrl+S; the rest stays as written", async () => {
    const row = $(`${B} [role='tree'][aria-label='Files'] [data-path='notes.md']`);
    await row.waitForExist({ timeout: 10_000 });
    await row.click();
    const editor = $(`${B} [role='textbox'][aria-label='Preview of notes.md (editable)']`);
    await editor.waitForExist({ timeout: 5_000 });
    const para = editor.$("p=first line");
    await para.click();
    await browser.keys(["End"]);
    for (const ch of " and more") await browser.keys([ch]);
    await editor.$("input[type='checkbox']").click();
    await browser.keys(["Control", "s"]);
    await browser.waitUntil(
      () => readFileSync(join(BETA, "notes.md"), "utf8").includes("and more"),
      { timeout: 5_000, timeoutMsg: "Ctrl+S did not save the preview's text" },
    );
    expect(readFileSync(join(BETA, "notes.md"), "utf8")).toBe(
      SOURCE.replace("first line", "first line and more").replace("* [ ] todo", "* [x] todo"),
    );
  });
});
