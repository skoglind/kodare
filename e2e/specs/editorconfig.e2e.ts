// T-INV-77 (DOC-07, DEC-000015 `formatting`, D-285..D-287): the project's `.editorconfig` with the real backend —
// a save applies only what it asks for (trailing whitespace, the final line break; `[*.md]` keeps Markdown hard
// breaks when it says so), Format applies it in the editor without saving, and Edit shows its indentation.
//
// Works in beta's `editorconfig-e2e/` folder, whose `.editorconfig` says `root = true` (beta has none of its own); the
// folder and its tabs are gone again at the end.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doubleClick, openContextMenu, refreshFiles } from "../helpers";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const TREE = `${B} [role='tree'][aria-label='Files']`;
const DIR = "editorconfig-e2e";
const row = (path: string) => $(`${TREE} [data-path='${path}']`);
const tab = (path: string) => $(`${B} [role='tab'][data-doc-id='${path}']`);
const contents = (title: string) => $(`${B} .cm-content[aria-label='Contents of ${title}']`);
const disk = (name: string) => readFileSync(join(BETA, DIR, name), "utf8");

function file(name: string, content: string) {
  mkdirSync(join(BETA, DIR), { recursive: true });
  writeFileSync(join(BETA, DIR, name), content);
}

/** Opens `name` as a kept tab in Edit. */
async function openInEdit(name: string) {
  const path = `${DIR}/${name}`;
  await row(path).waitForExist({ timeout: 5_000 });
  await doubleClick(row(path));
  await tab(path).waitForExist({ timeout: 5_000 });
  await $(`${B} .documents__modes`).$("button=Edit").click();
  await contents(name).waitForExist({ timeout: 5_000 });
}

/** Types `text` at the end of the active document and saves it with Ctrl+S. */
async function typeAtEndAndSave(name: string, text: string) {
  await contents(name).click();
  await browser.keys(["Control", "End"]);
  for (const ch of text) await browser.keys([ch]);
  await browser.keys(["Control", "s"]);
}

describe(".editorconfig: whitespace on save and Format (T-INV-77)", () => {
  before(async () => {
    file(
      ".editorconfig",
      "root = true\n\n[*]\nindent_style = space\nindent_size = 2\ntrim_trailing_whitespace = true\n" +
        "insert_final_newline = true\n\n[*.md]\ntrim_trailing_whitespace = false\n",
    );
    file("saved.txt", "a\n");
    file("format.txt", "x  \ny\t");
    file("hard.md", "line  \nnext\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await refreshFiles(B);
    await row(DIR).waitForExist({ timeout: 10_000 });
    await row(DIR).click(); // expanded: watched
    await row(`${DIR}/saved.txt`).waitForExist({ timeout: 5_000 });
  });

  after(() => rmSync(join(BETA, DIR), { recursive: true, force: true }));

  it("a save trims trailing whitespace and adds the final line break, as .editorconfig asks", async () => {
    await openInEdit("saved.txt");
    // Edit shows the indentation .editorconfig sets.
    await expect($(`${B} .documents__indent`)).toHaveText("Spaces: 2 (.editorconfig)", {
      wait: 5_000,
    });
    await typeAtEndAndSave("saved.txt", "b  ");
    await browser.waitUntil(() => disk("saved.txt") === "a\nb\n", {
      timeout: 5_000,
      timeoutMsg: `the save did not apply .editorconfig: ${JSON.stringify(disk("saved.txt"))}`,
    });
  });

  it("[*.md] with trim_trailing_whitespace = false keeps a Markdown hard break", async () => {
    await openInEdit("hard.md");
    await typeAtEndAndSave("hard.md", "z");
    await browser.waitUntil(() => disk("hard.md") === "line  \nnext\nz\n", {
      timeout: 5_000,
      timeoutMsg: `hard.md was not saved as expected: ${JSON.stringify(disk("hard.md"))}`,
    });
  });

  it("Format applies the rules in the editor without saving; an unedited file stays as it is", async () => {
    await openInEdit("format.txt");
    await $(`${B} .documents__options`).$("button=Format").click();
    // Each line's own text (WebDriver's getText joins CodeMirror's lines and trims them): the trailing space and
    // tab are gone, and insert_final_newline adds the last (empty) line.
    const lines = () =>
      browser.execute(
        (sel: string) =>
          [...document.querySelectorAll(`${sel} .cm-line`)].map((l) => l.textContent ?? ""),
        `${B} .cm-content[aria-label='Contents of format.txt']`,
      );
    let seen = "";
    await browser
      .waitUntil(async () => (seen = JSON.stringify(await lines())) === '["x","y",""]', {
        timeout: 5_000,
      })
      .catch(() => {
        throw new Error(`Format did not trim the trailing whitespace in the editor: ${seen}`);
      });
    expect(disk("format.txt")).toBe("x  \ny\t");
    // Every tab closed (the formatted one discarded), before the folder goes (after).
    await openContextMenu(tab(`${DIR}/format.txt`));
    await $("[role='menu']").$("[role='menuitem']=Close all").click();
    const discard = $(`${B} [role='alertdialog']`).$("button=Discard");
    await discard.waitForExist({ timeout: 5_000 });
    await discard.click();
    await expect(tab(`${DIR}/format.txt`)).not.toExist({ wait: 5_000 });
    expect(disk("format.txt")).toBe("x  \ny\t");
  });
});

// TASK-000103 (DEC-000049): the project's indentation, set in Settings › Project › Editor, is what Tab indents with in
// a file that does not tell — outside any .editorconfig — shared through config.json; "Use the default" removes it and
// the file is indented by the default again. Works in beta's `indent-e2e/` folder (no .editorconfig above it).
describe("the project's indentation in Settings › Project › Editor (TASK-000103)", () => {
  const FLAT = "indent-e2e";
  const config = join(BETA, ".kodare/config.json");
  let kept: string | null = null;
  const shared = () =>
    (JSON.parse(readFileSync(config, "utf8")) as { documents?: Record<string, unknown> })
      .documents ?? {};
  const settings = async () => {
    await $(`${B} [role='tablist'][aria-label='Right panel']`).$("button=Settings").click();
    const view = $(`${B} .settings`);
    await view.waitForDisplayed({ timeout: 5_000 });
    const editor = view.$("#settings-project-editor");
    await editor.scrollIntoView();
    return { view, editor };
  };

  before(async () => {
    kept = existsSync(config) ? readFileSync(config, "utf8") : null;
    mkdirSync(join(BETA, FLAT), { recursive: true });
    writeFileSync(join(BETA, FLAT, "flat.txt"), "a\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await refreshFiles(B);
    await row(FLAT).waitForExist({ timeout: 10_000 });
    await row(FLAT).click();
    await row(`${FLAT}/flat.txt`).waitForExist({ timeout: 5_000 });
  });

  after(() => {
    rmSync(join(BETA, FLAT), { recursive: true, force: true });
    if (kept === null) rmSync(config, { force: true });
    else writeFileSync(config, kept);
  });

  it("is written to config.json, shown in Edit as the project's, and Use the default brings the default back", async () => {
    const { view } = await settings();
    // Not set in the project: the global defaults, said as such.
    await expect(view.$("span=Default: Automatic")).toBeExisting({ wait: 5_000 });
    await view
      .$("select[aria-label='Indent with in this project']")
      .selectByAttribute("value", "tabs");
    await browser.waitUntil(() => existsSync(config) && shared().indentWith === "tabs", {
      timeout: 5_000,
      timeoutMsg: "documents.indentWith was not written to config.json",
    });
    const width = view.$("input[aria-label='Tab width in this project']");
    await width.click();
    await browser.keys(["Control", "a"]);
    await browser.keys(["3"]);
    await view.$("#settings-project-editor").click(); // saved when the field is left
    await browser.waitUntil(() => shared().tabWidth === 3, {
      timeout: 5_000,
      timeoutMsg: "documents.tabWidth was not written to config.json",
    });
    // A file with too few indented lines, outside any .editorconfig: the project's choice.
    const path = `${FLAT}/flat.txt`;
    await doubleClick(row(path));
    await tab(path).waitForExist({ timeout: 5_000 });
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await contents("flat.txt").waitForExist({ timeout: 5_000 });
    await expect($(`${B} .documents__indent`)).toHaveText("Tabs: 3 (project)", { wait: 5_000 });
    // Use the default, for both: the keys go.
    await settings();
    await view.$("button[aria-label='Indent with: use the default']").click();
    await browser.waitUntil(() => shared().indentWith === undefined, {
      timeout: 5_000,
      timeoutMsg: "documents.indentWith was not removed from config.json",
    });
    await view.$("button[aria-label='Tab width: use the default']").click();
    await browser.waitUntil(() => shared().tabWidth === undefined, {
      timeout: 5_000,
      timeoutMsg: "documents.tabWidth was not removed from config.json",
    });
    // Back to Documents (Settings shows in place of the document tabs): the file is indented by the default again.
    await $(`${B} [role='tablist'][aria-label='Right panel']`).$("button=Documents").click();
    await tab(path).click();
    await expect($(`${B} .documents__indent`)).toHaveText("Spaces: 4", { wait: 5_000 });
    await openContextMenu(tab(path));
    await $("[role='menu']").$("[role='menuitem']=Close all").click();
    await expect(tab(path)).not.toExist({ wait: 5_000 });
  });
});
