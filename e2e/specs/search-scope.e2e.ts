// TASK-000102: "Search in files" searches one folder of the project, the whole project by default. The scope bar
// below the field shows it; "Search in folder…" on a folder in the Explorer sets it; the picker lists the project's
// folders (typing filters, Enter chooses); ✕ goes back to the whole project. Hits and their count are the folder's.
//
// The app starts with alpha and beta (wdio.conf.ts); the spec fills beta's folder and refreshes its Explorer.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refreshFiles } from "../helpers";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const TREE = `${B} [role='tree'][aria-label='Files']`;
const row = (path: string) => $(`${TREE} [data-path='${path}']`);
const STATUS = `${B} .search-results__status`;
const CHIP = `${B} .search-scope__chip`;
/** The chip's accessible name (WebKitWebDriver reads only "▾" as the chip's text, its ellipsized label left out). */
const chipName = (label: string) => `Folder searched: ${label}. Choose another folder`;

function file(rel: string, content: string) {
  const path = join(BETA, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

/** The rows of the search results, as text. */
const resultRows = () =>
  browser.execute(() =>
    [
      ...document.querySelectorAll(
        "[aria-label='beta'] [aria-label='Search results'] [role='treeitem']",
      ),
    ].map((r) => r.textContent),
  );

/** Waits until the results are `rows` and the status says `status` (a new search starts 250 ms after a change, so
 * the previous results are still shown meanwhile). */
async function expectResults(status: string, rows: string[]) {
  await browser.waitUntil(async () => JSON.stringify(await resultRows()) === JSON.stringify(rows), {
    timeout: 5_000,
    timeoutMsg: `the results did not become ${JSON.stringify(rows)}`,
  });
  await expect($(STATUS)).toHaveText(status);
}

describe("Search in files: the folder searched (TASK-000102)", () => {
  before(async () => {
    file("scope-a/inner/one.md", "zebra-q102 one\n");
    file("scope-b/two.md", "zebra-q102 two\n");
    file("top.md", "zebra-q102 top\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await refreshFiles(B);
    await row("scope-a").waitForExist({ timeout: 10_000 });
  });

  it("searches the whole project by default; Search in folder… limits the hits and the count to the folder", async () => {
    const field = await $(`${B} input[aria-label='Search in files']`);
    await field.click();
    await field.setValue("zebra-q102");
    await expect($(STATUS)).toHaveText("3 hits");
    await expect($(CHIP)).toHaveAttribute("aria-label", chipName("Whole project"));
    await expect($(`${CHIP} .search-scope__path`)).toBeDisplayed();
    // Back to the tree (the results take its place), then the folder's menu from the keyboard (pointer right-clicks
    // hang while the screen is locked).
    await browser.keys("Escape");
    await expect($(CHIP)).not.toBeExisting();
    await row("scope-a").click();
    await browser.keys(["Shift", "F10"]);
    await $("[role='menu']").waitForExist({ timeout: 5_000 });
    await $("[role='menuitem']=Search in folder…").click();
    await expect(field).toBeFocused();
    // The folder chosen is shown with no query yet; the next query searches only there.
    await expect($(CHIP)).toHaveAttribute("aria-label", chipName("scope-a"));
    await field.setValue("zebra-q102");
    await expectResults("1 hit", ["scope-a", "inner", "one.md:1zebra-q102 one"]);
  });

  it("the picker lists the folders; typing filters and Enter chooses; ✕ searches the whole project again", async () => {
    await $(CHIP).click();
    const filter = await $(`${B} input[aria-label='Filter folders']`);
    await expect(filter).toBeFocused();
    await $(`${B} [role='option'][data-path='scope-b']`).waitForExist({ timeout: 5_000 });
    await filter.setValue("scope-b");
    await expect($$(`${B} [role='option']`)).toBeElementsArrayOfSize(1);
    await browser.keys("Enter");
    await expect(filter).not.toBeExisting();
    await expect($(CHIP)).toBeFocused();
    await expectResults("1 hit", ["scope-b", "two.md:1zebra-q102 two"]);
    await $(`${B} button[aria-label='Search the whole project']`).click();
    await expectResults("3 hits", [
      "scope-a",
      "inner",
      "one.md:1zebra-q102 one",
      "scope-b",
      "two.md:1zebra-q102 two",
      "top.md:1zebra-q102 top",
    ]);
    await expect($(CHIP)).toHaveAttribute("aria-label", chipName("Whole project"));
    // Esc in the field ends the search; with the whole project searched the scope bar goes with it.
    await $(`${B} input[aria-label='Search in files']`).click();
    await browser.keys("Escape");
    await expect($(CHIP)).not.toBeExisting();
    await expect($(TREE)).toBeDisplayed();
  });
});
