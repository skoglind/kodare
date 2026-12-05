// M3 end-to-end coverage, Explorer part (T-M3-05): tree, lazy expansion, keyboard, refresh, excludes, links, rename.
//
// The app starts with alpha and beta (wdio.conf.ts); the spec fills beta's folder and uses the Explorer's refresh
// control to pick the files up (which also covers AC-M3-12).
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { doubleClick, LOCKED, refreshFiles, settledTree } from "../helpers";
import { DIAGRAMS } from "../../tests/frozen/diagrams";
import { E2E_APPLICATION, E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const TREE = `${B} [role='tree'][aria-label='Files']`;
/** A 1×1 PNG. */
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PALETTE = () => $("[role='dialog'][aria-label='Quick open']");
const row = (path: string) => $(`${TREE} [data-path='${path}']`);

function file(rel: string, content = "") {
  const path = join(BETA, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

const savedExplorer = (): { expanded: string[]; showExcluded: boolean } | null => {
  const path = join(BETA, ".kodare/project.json");
  if (!existsSync(path)) return null;
  return (JSON.parse(readFileSync(path, "utf8")) as { explorer?: never }).explorer ?? null;
};

/** Opens the context menu on a row from the keyboard (select + Shift+F10); pointer right-clicks hang while the
 * screen is locked (WebKitWebDriver). */
async function menuOn(path: string) {
  await row(path).click();
  await browser.keys(["Shift", "F10"]);
  await $("[role='menu']").waitForExist({ timeout: 5_000 });
}

/**
 * The viewport centres of two rows for a pointer drag from the first onto the second, read in one go once the tree is
 * still (TASK-000093). Not WebDriver's element rect: WebKitWebDriver scrolls an element into view to measure it, so
 * measuring two rows that do not fit in the tree at once scrolls it between the two reads, and the drag then aims at a
 * place another row has taken (the m3 drags failed so, whatever the windows' app id). The tree also re-lists folders a
 * moment after a refresh or a move, which shifts the rows below. The source is scrolled into view here, and both rows
 * must then be inside the tree's visible area.
 */
async function dragRows(source: string, target: string) {
  await settledTree(B);
  const res = await browser.execute(
    (tree: string, paths: string[]) => {
      const el = document.querySelector<HTMLElement>(tree);
      const rows = paths.map((p) => el?.querySelector<HTMLElement>(`[data-path='${p}']`) ?? null);
      if (!el || rows.some((r) => r === null)) return "a row is not rendered";
      rows[0]!.scrollIntoView({ block: "center" });
      const box = el.getBoundingClientRect();
      const rects = rows.map((r) => r!.getBoundingClientRect());
      if (rects.some((r) => r.top < box.top || r.bottom > box.bottom))
        return `the rows do not fit in the tree's ${Math.round(box.height)} px at once`;
      return rects.map((r) => ({
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
      }));
    },
    TREE,
    [source, target],
  );
  if (typeof res === "string") throw new Error(`cannot drag ${source} onto ${target}: ${res}`);
  return res as [{ x: number; y: number }, { x: number; y: number }];
}

describe("M3 Explorer", () => {
  before(async () => {
    file("src/main.rs", "fn main() {}\n");
    file("README.md", "# Beta\n");
    file("node_modules/pkg/index.js", "");
    file(".kodare/settings.json", JSON.stringify({ explorer: { exclude: ["node_modules"] } }));
    symlinkSync("/etc", join(BETA, "out"));
    await $(`.tab__label[title='${BETA}']`).click();
    await refreshFiles(B);
    await row("README.md").waitForExist({ timeout: 10_000 });
  });

  it("lists the root, hides excluded entries and marks a link out of the project (AC-M3-10, -13, -14)", async () => {
    await expect(row("src")).toExist();
    await expect(row("node_modules")).not.toExist();
    const out = await row("out");
    await expect(out).toHaveAttribute("aria-disabled", "true");
    await expect(out).toHaveAttribute("title", expect.stringContaining("outside the project"));
  });

  it("the 'Show excluded files' setting shows excluded entries dimmed (AC-M3-13, F14-10, F14-13)", async () => {
    await expect($(`${B} button[aria-pressed]`)).not.toExist(); // no toolbar
    // Settings is the right panel's own tab, beside Documents (D-095).
    await $(`${B} [role='tablist'][aria-label='Right panel']`).$("button=Settings").click();
    // A global setting: in Settings' Global tab, beside the project's own one (D-110, D-111).
    await $(`${B} .settings [role='tablist'][aria-label='Settings']`).$("button=Global").click();
    const toggle = await $(`${B} input[aria-label='Show excluded files']`);
    await toggle.waitForExist({ timeout: 5_000 });
    await toggle.click();
    await row("node_modules").waitForExist({ timeout: 10_000 });
    await expect(row("node_modules")).toHaveElementClass("explorer__row--excluded");
    await toggle.click();
    await row("node_modules").waitForExist({ reverse: true, timeout: 10_000 });
    // Back to Documents (later steps use the documents' tab row).
    await $(`${B} [role='tablist'][aria-label='Right panel']`).$("button=Documents").click();
  });

  it("expands a directory on click and navigates with the keyboard (AC-M3-10)", async () => {
    await row("src").click();
    await row("src/main.rs").waitForExist({ timeout: 5_000 });
    await expect(row("src")).toHaveAttribute("aria-expanded", "true");
    await browser.waitUntil(() => savedExplorer()?.expanded.includes("src") === true, {
      timeout: 5_000,
      timeoutMsg: "the expanded directory was not saved",
    });
    // src is selected (clicked): Down moves to its child, Left goes back to the parent, Left again collapses.
    await browser.keys(["ArrowDown"]);
    await expect(row("src/main.rs")).toHaveAttribute("aria-selected", "true");
    await browser.keys(["ArrowLeft"]);
    await expect(row("src")).toHaveAttribute("aria-selected", "true");
    await browser.keys(["ArrowLeft"]);
    await row("src/main.rs").waitForExist({ reverse: true, timeout: 5_000 });
    await browser.keys(["ArrowRight"]);
    await row("src/main.rs").waitForExist({ timeout: 5_000 });
  });

  it("renames inline with F2; an existing name keeps the input open (AC-M3-34)", async () => {
    await row("README.md").click();
    await browser.keys(["F2"]);
    const input = await $(`${TREE} input`);
    await input.waitForExist({ timeout: 5_000 });
    await input.setValue("src");
    await browser.keys(["Enter"]);
    await expect($(`${TREE} [role='alert']`)).toHaveText(expect.stringContaining("already exists"));
    await input.setValue("NOTES.md");
    await browser.keys(["Enter"]);
    await row("NOTES.md").waitForExist({ timeout: 5_000 });
    expect(existsSync(join(BETA, "NOTES.md"))).toBe(true);
    expect(existsSync(join(BETA, "README.md"))).toBe(false);
  });

  it("a click opens a file in Documents; Edit + Ctrl+S saves it (AC-M3-11, -16, -19 edit)", async () => {
    await row("src/main.rs").click();
    const tab = await $(`${B} [role='tab'][data-doc-id='src/main.rs']`);
    await tab.waitForExist({ timeout: 5_000 });
    await expect(tab).toHaveAttribute("aria-selected", "true");
    const text = await $(`${B} .cm-content[aria-label='Contents of main.rs']`);
    await browser.waitUntil(async () => (await text.getText()).includes("fn main() {}"), {
      timeout: 5_000,
      timeoutMsg: "the file's text was not shown",
    });
    // Highlighted as Rust; line numbers and fold markers in View too (AC-M3-23, -44, TASK-000101; D-060 had none).
    await expect($(`${B} .documents__code[data-language='rust']`)).toExist();
    await expect($(`${B} .documents__code .cm-lineNumbers`)).toExist();
    await expect($(`${B} .documents__code .cm-foldGutter`)).toExist();
    // Tokens are coloured under the app's CSP (CodeMirror's injected styles apply, F-T-M3-08-04).
    const colours = await browser.execute(() => {
      const line = document.querySelector(".documents__code .cm-line");
      const span = line?.querySelector("span[class]");
      return [span && getComputedStyle(span).color, line && getComputedStyle(line).color];
    });
    expect(colours[0]).toBeTruthy();
    expect(colours[0]).not.toBe(colours[1]);
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await text.click();
    await browser.keys(["End"]);
    for (const ch of " // x") await browser.keys([ch]);
    await expect(
      $(`${B} [role='tab'][data-doc-id='src/main.rs'][aria-label$='unsaved changes']`),
    ).toExist();
    await browser.keys(["Control", "s"]);
    await browser.waitUntil(
      () => readFileSync(join(BETA, "src/main.rs"), "utf8").includes("// x"),
      {
        timeout: 5_000,
        timeoutMsg: "Ctrl+S did not save",
      },
    );
    await expect(
      $(`${B} [role='tab'][data-doc-id='src/main.rs'][aria-label$='unsaved changes']`),
    ).not.toExist();
  });

  it("Ctrl+N in a focused terminal reaches the shell; from Documents it opens Untitled-1 (AC-M3-43, DEC-000015)", async () => {
    await $(`${B} [data-terminal-role='personal'] .terminal__xterm`).click();
    for (const ch of "cat -v > keys.txt") await browser.keys([ch]);
    await browser.keys(["Enter"]);
    // The redirection creates keys.txt as soon as cat runs.
    await browser.waitUntil(() => existsSync(join(BETA, "keys.txt")), {
      timeout: 5_000,
      timeoutMsg: "cat did not start",
    });
    // readline's next-history key goes to the program (T-INV-56): cat -v writes it as ^N.
    await browser.keys(["Control", "n"]);
    await browser.keys(["x"]);
    await browser.keys(["Enter"]);
    await browser.keys(["Control", "d"]);
    await browser.waitUntil(
      () =>
        existsSync(join(BETA, "keys.txt")) && readFileSync(join(BETA, "keys.txt"), "utf8") !== "",
      {
        timeout: 5_000,
        timeoutMsg: "cat did not write keys.txt",
      },
    );
    expect(readFileSync(join(BETA, "keys.txt"), "utf8")).toBe("^Nx\n");
    await expect($(`${B} [role='tab'][data-doc-id='/untitled/1']`)).not.toExist();
    // Outside the terminals Ctrl+N is a new document.
    await $(`${B} [role='tab'][data-doc-id='src/main.rs']`).click();
    await browser.keys(["Control", "n"]);
    await expect($(`${B} [role='tab'][data-doc-id='/untitled/1']`)).toExist();
  });

  it("the untitled document is saved through the save dialog (AC-M3-43)", async () => {
    await $(`${B} [role='tab'][data-doc-id='/untitled/1']`).click();
    const text = await $(`${B} .cm-content[aria-label='Contents of Untitled-1']`);
    await text.click();
    for (const ch of "hello") await browser.keys([ch]);
    await browser.keys(["Control", "s"]);
    const name = await $(`${B} [role='dialog'] input`);
    await name.waitForExist({ timeout: 5_000 });
    await expect(name).toBeFocused();
    // Preselected: the folder of the file last selected in the Explorer (src/main.rs).
    await expect($(`${B} [role='dialog'] [role='treeitem'][data-path='src']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    for (const ch of "hello.txt") await browser.keys([ch]);
    await browser.keys(["Enter"]);
    await browser.waitUntil(() => existsSync(join(BETA, "src/hello.txt")), {
      timeout: 5_000,
      timeoutMsg: "the save dialog did not create src/hello.txt",
    });
    expect(readFileSync(join(BETA, "src/hello.txt"), "utf8")).toBe("hello");
    await expect($(`${B} [role='tab'][data-doc-id='src/hello.txt']`)).toExist();
    // The Explorer shows the new file (src is expanded).
    await row("src/hello.txt").waitForExist({ timeout: 5_000 });
  });

  it("closing a dirty tab asks; Discard closes without saving (AC-M3-17)", async () => {
    const text = await $(`${B} .cm-content[aria-label='Contents of hello.txt']`);
    await text.click();
    await browser.keys(["!"]);
    await $(`${B} button[aria-label='Close hello.txt']`).click();
    const discard = await $(`${B} [role='alertdialog']`).$("button=Discard");
    await discard.waitForExist({ timeout: 5_000 });
    await discard.click();
    await expect($(`${B} [role='tab'][data-doc-id='src/hello.txt']`)).not.toExist();
    expect(readFileSync(join(BETA, "src/hello.txt"), "utf8")).toBe("hello");
  });

  it("Markdown opens in the editable preview, sanitized: images, outline, a safe Mermaid diagram; Ctrl+click on a relative link opens it (AC-M3-19..22, AC-CHG10-05, -06)", async () => {
    file(
      "guide.md",
      [
        "# Guide",
        "",
        "<script>window.__pwned = 1</script>",
        "",
        '<img src=x onerror="window.__pwned = 2">',
        "",
        "![logo](img/logo.png) ![remote](https://example.com/a.png)",
        "",
        "## Usage",
        "",
        "[next](docs/next.md)",
        "",
        "```mermaid",
        "graph TD",
        "  A[\"<b onmouseover='window.__pwned = 3'>bold</b>\"] --> B",
        "  click A call alert()",
        '  click B href "javascript:window.__pwned = 4"',
        "```",
        "",
      ].join("\n"),
    );
    file("docs/next.md", "# Next\n");
    file("img/.keep");
    writeFileSync(join(BETA, "img/logo.png"), Buffer.from(PNG_1X1, "base64"));
    await refreshFiles(B);
    await row("guide.md").waitForExist({ timeout: 5_000 });
    await row("guide.md").click();
    const preview = await $(`${B} [aria-label='Preview of guide.md (editable)']`);
    await preview.waitForExist({ timeout: 5_000 });
    // Keys named "error" would be read as a WebDriver error by the client, hence "failure".
    const state = () =>
      browser.execute(() => {
        const root = document.querySelector("[aria-label='Preview of guide.md (editable)']");
        const svg = root?.querySelector(".md-mermaid svg");
        // ProseMirror's own separator images are not the document's.
        const img = root?.querySelector<HTMLImageElement>("img[alt='logo']");
        return {
          h1: root?.querySelector("h1")?.textContent ?? null,
          scripts: root?.querySelectorAll("script, [onerror]").length ?? -1,
          svg: svg !== null && svg !== undefined,
          // AC-M3-22: no script, handler attributes, javascript: URLs or HTML in the inserted SVG.
          svgUnsafe: svg
            ? [...svg.querySelectorAll("*")].flatMap((el) => [
                ...(["script", "foreignObject", "a"].includes(el.localName) ? [el.localName] : []),
                ...[...el.attributes]
                  .filter((a) => a.name.startsWith("on") || /javascript:/i.test(a.value))
                  .map((a) => `${el.localName}@${a.name}`),
              ])
            : null,
          image: img
            ? img.src.startsWith("blob:") && img.complete && img.naturalWidth === 1
            : false,
          // `<img src=x onerror=…>` is in the HTML subset (T-INV-66): it asks for project file "x" (missing: a
          // note), its handler gone; only the logo becomes a picture.
          remote:
            [...(root?.querySelectorAll(".md-blocked-image") ?? [])]
              .map((e) => e.textContent ?? "")
              .find((t) => t.startsWith("Remote")) ?? null,
          images:
            root?.querySelectorAll("img:not(.ProseMirror-separator)[src^='blob:']").length ?? -1,
          pwned: (window as unknown as { __pwned?: number }).__pwned ?? 0,
          failure: root?.querySelector("p.md-mermaid-error")?.textContent ?? null,
        };
      });
    await browser
      .waitUntil(
        async () => {
          const s = await state();
          return (s.svg && s.image) || s.failure !== null;
        },
        { timeout: 15_000, timeoutMsg: "the diagram or the image did not appear" },
      )
      .catch(async (e: unknown) => {
        throw new Error(`${String(e)}: ${JSON.stringify(await state())}`);
      });
    expect(await state()).toEqual({
      h1: "Guide",
      scripts: 0,
      svg: true,
      svgUnsafe: [],
      image: true,
      remote: "Remote image not loaded: https://example.com/a.png",
      images: 1,
      pwned: 0,
      failure: null,
    });
    // The outline lists the headings.
    await $(`${B} .md-preview__outline-toggle`).click();
    await $(`${B} nav[aria-label='Outline']`).$("button=Usage").click();
    // Ctrl+click follows a link (a plain click places the caret).
    await browser.execute(() => {
      const a = document.querySelector("[aria-label='Preview of guide.md (editable)'] a");
      a?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    });
    await expect($(`${B} [role='tab'][data-doc-id='docs/next.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("CSV as a table, images, logs without ANSI, binary and too-large files explained (AC-M3-24..26, -44)", async () => {
    file(
      "views/data.csv",
      'name,note\r\nAda,"a, b"\r\n' +
        Array.from({ length: 6000 }, (_, i) => `r${i},x`).join("\r\n"),
    );
    file("views/app.log", "\x1b[31merror\x1b[0m one\n\x1b]0;title\x07two\n");
    file("views/blob.bin", "\0\x01\x02binary");
    writeFileSync(join(BETA, "views/latin1.txt"), Buffer.from("räksmörgås", "latin1"));
    file("views/.keep");
    writeFileSync(join(BETA, "views/pic.png"), Buffer.from(PNG_1X1, "base64"));
    writeFileSync(join(BETA, "views/huge.txt"), Buffer.alloc(51 * 1024 * 1024, 0x61));
    await refreshFiles(B);
    await row("views").waitForExist({ timeout: 5_000 });
    await row("views").click();
    await row("views/data.csv").waitForExist({ timeout: 5_000 });

    await row("views/data.csv").click();
    const table = await $(`${B} [aria-label='Table of data.csv']`);
    await table.waitForExist({ timeout: 5_000 });
    expect(
      await browser.execute(() => {
        const t = document.querySelector("[aria-label='Table of data.csv']")!;
        return {
          header: [...t.querySelectorAll("th")].map((c) => c.textContent),
          first: [...t.querySelectorAll("tbody tr:first-child td")].map((c) => c.textContent),
          rows: t.querySelector("table")?.getAttribute("aria-rowcount"),
          // Virtualised: only the rows around the view are in the DOM (F-T-M3-10-03).
          rendered: t.querySelectorAll("tbody tr[aria-rowindex]").length < 200,
          gutters: document.querySelectorAll("[aria-label='beta'] .cm-gutters").length,
        };
      }),
    ).toEqual({
      header: ["name", "note"],
      first: ["Ada", "a, b"],
      rows: "5001",
      rendered: true,
      gutters: 0,
    });
    // The last of the 5 000 rows below the header is reachable by scrolling.
    await browser.execute(() => {
      const t = document.querySelector("[aria-label='Table of data.csv']")!;
      t.scrollTop = t.scrollHeight;
      t.dispatchEvent(new Event("scroll"));
    });
    await browser.waitUntil(
      () =>
        browser.execute(
          () =>
            document.querySelector("[aria-label='Table of data.csv'] tr[aria-rowindex='5001'] td")
              ?.textContent === "r4998",
        ),
      { timeout: 5_000, timeoutMsg: "the last row did not appear" },
    );
    await expect($(`${B} .documents__notice`)).toHaveText(
      "Showing the first 5,000 rows. Use Edit for the whole file.",
    );

    // CSV offers Table / Edit only (D-068); Edit has line numbers (AC-M3-44).
    await expect($(`${B} .documents__modes`).$("button=View")).not.toExist();
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await expect($(`${B} .cm-lineNumbers`)).toExist();

    await row("views/app.log").click();
    const log = await $(`${B} [aria-label='Contents of app.log']`);
    await log.waitForExist({ timeout: 5_000 });
    expect(
      await browser.execute(() =>
        [
          ...document.querySelectorAll(
            "[aria-label='beta'] [aria-label='Contents of app.log'] .cm-line",
          ),
        ].map((l) => l.textContent),
      ),
    ).toEqual(["error one", "two", ""]);
    // A log's View has line numbers: its lines are the file's (TASK-000101; D-060 had none).
    await expect($(`${B} .cm-lineNumbers`)).toBeExisting();

    await row("views/pic.png").click();
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const img = document.querySelector<HTMLImageElement>(
            "[aria-label='beta'] .documents__image img",
          );
          return !!img && img.src.startsWith("blob:") && img.complete && img.naturalWidth === 1;
        }),
      { timeout: 5_000, timeoutMsg: "the image was not shown" },
    );

    await row("views/blob.bin").click();
    await expect($(`${B} .documents__note`)).toHaveText(
      expect.stringContaining("blob.bin looks like a binary file"),
    );
    // The note offers a way on (T-INV-63, DOC-08); not clicked: it would open the desktop's file manager.
    await expect($(`${B} .documents__note-actions`).$("button=Show in file manager")).toExist();

    // Text in another encoding: shown decoded, read-only, the encoding named (T-INV-63, DEC-000015 `encodings`).
    await row("views/latin1.txt").click();
    await expect($(`${B} .documents__notice`)).toHaveText(
      "latin1.txt is encoded as Windows-1252 (Latin-1), not UTF-8. It is shown read-only, since Kodare saves UTF-8 only.",
    );
    await expect($(`${B} [aria-label='Contents of latin1.txt'] .cm-line`)).toHaveText("räksmörgås");
    await expect($(`${B} .documents__modes`).$("button=Edit")).toBeDisabled();

    // Over 50 MiB: its first 5 MiB, read-only, its size named (AC-M3-26, amended by T-INV-71, STAB-20); the UI
    // answers at once.
    await row("views/huge.txt").click();
    // Kodare opens nothing larger: the notice names a pager and offers the ways there (TASK-000098, DEC-000049);
    // not clicked: they would type into the Personal terminal or open the desktop's file manager.
    const notice = $(`${B} .documents__notice`);
    await expect(notice).toHaveText(
      expect.stringContaining(
        "huge.txt is 51.0 MB: only its first 5 MB are shown (whole lines), read-only. To read all of it, use a pager in a terminal (less -- 'huge.txt' in its folder) or another program from the file manager.",
      ),
    );
    for (const action of ["Copy command", "Open folder in terminal", "Show in file manager"])
      await expect(notice.$(`button=${action}`)).toExist();
    await expect($(`${B} .documents__modes`).$("button=Edit")).toBeDisabled();
    const started = Date.now();
    await row("views/data.csv").click();
    await expect($(`${B} [role='tab'][data-doc-id='views/data.csv']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("search: typing shows hits in a filtered tree; a hit opens with the match selected; Esc restores the tree (AC-M3-38, -39)", async () => {
    file("finds/deep/target.md", "# Title\n\nfind the Zebra-T11 here\n");
    file("finds/other.txt", "zebra-t11 twice: ZEBRA-T11\n");
    const field = await $(`${B} input[aria-label='Search in files']`);
    await field.click();
    await field.setValue("zebra-t11");
    const results = await $(`${B} [role='tree'][aria-label='Search results']`);
    await results.waitForExist({ timeout: 5_000 });
    await expect($(`${B} .search-results__status`)).toHaveText("2 hits");
    expect(
      await browser.execute(() =>
        [
          ...document.querySelectorAll(
            "[aria-label='beta'] [aria-label='Search results'] [role='treeitem']",
          ),
        ].map((r) => r.textContent),
      ),
    ).toEqual([
      "finds",
      "deep",
      "target.md:3find the Zebra-T11 here",
      "other.txt:1zebra-t11 twice: ZEBRA-T11",
    ]);
    await expect($(`${B} [role='tree'][aria-label='Files']`)).not.toBeDisplayed();
    await results.$("[data-path='finds/deep/target.md']").click();
    // Markdown opens in Edit with exactly the match selected (D-031).
    await expect($(`${B} [role='tab'][data-doc-id='finds/deep/target.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect($(`${B} .documents__modes`).$("button=Edit")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await browser.waitUntil(
      () => browser.execute(() => document.getSelection()?.toString() === "Zebra-T11"),
      { timeout: 5_000, timeoutMsg: "the match was not selected" },
    );
    await field.click();
    await browser.keys("Escape");
    await expect(results).not.toBeExisting();
    await expect($(`${B} [role='tree'][aria-label='Files']`)).toBeDisplayed();
    await expect(row("finds/deep/target.md")).toHaveAttribute("aria-selected", "true");
  });

  it("Ctrl+P from a terminal never reaches the shell; Esc returns the focus (AC-M3-40, REQ-TERM-08)", async () => {
    await $(`${B} [data-terminal-role='personal'] .terminal__xterm`).click();
    for (const ch of "cat -v > qo-keys.txt") await browser.keys([ch]);
    await browser.keys(["Enter"]);
    await browser.waitUntil(() => existsSync(join(BETA, "qo-keys.txt")), {
      timeout: 5_000,
      timeoutMsg: "cat did not start",
    });
    await browser.keys(["Control", "p"]);
    await expect(PALETTE()).toExist();
    await browser.keys(["Escape"]);
    await expect(PALETTE()).not.toExist();
    // The focus is back in the terminal: the next key reaches the shell.
    await browser.keys(["y"]);
    // A click outside the palette (left of it) also gives the focus back (F-T-M3-12-05). Pointer actions with an
    // offset hang while the screen is locked (as drags do), so this part needs an unlocked session.
    const locked = LOCKED;
    if (!locked) {
      await browser.keys(["Control", "p"]);
      await expect(PALETTE()).toExist();
      const { width } = await browser.getWindowSize();
      await $(".quick-open__backdrop").click({ x: -Math.floor(width / 2) + 20, y: 0 });
      await expect(PALETTE()).not.toExist();
      await browser.keys(["z"]);
    }
    await browser.keys(["Enter"]);
    await browser.keys(["Control", "d"]);
    await browser.waitUntil(() => readFileSync(join(BETA, "qo-keys.txt"), "utf8") !== "", {
      timeout: 5_000,
      timeoutMsg: "cat did not write",
    });
    expect(readFileSync(join(BETA, "qo-keys.txt"), "utf8")).toBe(locked ? "y\n" : "yz\n");
  });

  it("Ctrl+P: name:line opens at the line and reveals the file; from a Markdown preview too; a hidden Explorer is shown (AC-M3-40, -42)", async () => {
    // From the Explorer, with the file's folder collapsed.
    await row("finds").click(); // collapses (it was expanded by the search's reveal)
    await expect(row("finds/deep")).not.toExist();
    await browser.keys(["Control", "p"]);
    const input = await $("[role='dialog'][aria-label='Quick open'] input");
    await expect(input).toBeFocused();
    for (const ch of "target.md:3") await browser.keys([ch]);
    await expect(
      $(
        "[role='dialog'][aria-label='Quick open'] [role='option'][aria-selected='true'] .quick-open__name",
      ),
    ).toHaveText("target.md");
    await browser.keys(["Enter"]);
    await expect(PALETTE()).not.toExist();
    await expect($(`${B} [role='tab'][data-doc-id='finds/deep/target.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect($(`${B} .cm-activeLine`)).toHaveText("find the Zebra-T11 here");
    await expect(row("finds/deep/target.md")).toHaveAttribute("aria-selected", "true");

    // From a Markdown preview: Esc returns the focus there.
    await row("guide.md").click();
    const preview = await $(`${B} [aria-label='Preview of guide.md (editable)']`);
    await preview.click();
    await browser.keys(["Control", "p"]);
    await expect(PALETTE()).toExist();
    await browser.keys(["Escape"]);
    await expect(preview).toBeFocused();

    // A hidden Explorer is shown and the chosen file revealed.
    await browser.keys(["Control", "Shift", "b"]);
    await expect($(`${B} [role='tree'][aria-label='Files']`)).not.toExist();
    await browser.keys(["Control", "p"]);
    for (const ch of "next.md") await browser.keys([ch]);
    await browser.keys(["Enter"]);
    await expect(row("docs/next.md")).toHaveAttribute("aria-selected", "true");
    await expect($(`${B} [role='tab'][data-doc-id='docs/next.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("every common Mermaid diagram type draws under freezePrototype (F-T-M3-09-02)", async () => {
    const names = Object.keys(DIAGRAMS);
    file(
      "diagrams.md",
      names.map((n) => `## ${n}\n\n\`\`\`mermaid\n${DIAGRAMS[n]}\n\`\`\`\n`).join("\n"),
    );
    await refreshFiles(B);
    await row("diagrams.md").waitForExist({ timeout: 5_000 });
    await row("diagrams.md").click();
    await $(`${B} [aria-label='Preview of diagrams.md (editable)']`).waitForExist({
      timeout: 5_000,
    });
    const results = () =>
      browser.execute(() =>
        [
          ...(document
            .querySelector("[aria-label='Preview of diagrams.md (editable)']")
            ?.querySelectorAll(".md-mermaid") ?? []),
        ].map((el) =>
          el.querySelector("svg")
            ? "ok"
            : (el.querySelector("p.md-mermaid-error")?.textContent ?? "pending"),
        ),
      );
    await browser.waitUntil(
      async () => {
        const r = await results();
        return r.length === names.length && !r.includes("pending");
      },
      { timeout: 60_000, timeoutMsg: "not every diagram finished" },
    );
    const r = await results();
    expect(
      names.filter((_, i) => r[i] !== "ok").map((n) => `${n}: ${r[names.indexOf(n)]}`),
    ).toEqual([]);
  });

  it("context menu: New folder, Cut and Paste move a file into it (AC-M3-15, -36)", async () => {
    await menuOn("NOTES.md");
    await $("[role='menuitem']=New folder").click();
    const input = await $(`${TREE} input[aria-label='Name of the new folder']`);
    await input.waitForExist({ timeout: 5_000 });
    for (const ch of "lib2") await browser.keys([ch]);
    await browser.keys(["Enter"]);
    await row("lib2").waitForExist({ timeout: 5_000 });
    await menuOn("NOTES.md");
    await $("[role='menuitem']*=Cut").click();
    await expect(row("NOTES.md")).toHaveElementClass("explorer__row--cut");
    await menuOn("lib2");
    await $("[role='menuitem']*=Paste").click();
    await browser.waitUntil(() => existsSync(join(BETA, "lib2/NOTES.md")), {
      timeout: 5_000,
      timeoutMsg: "Paste did not move NOTES.md",
    });
    expect(existsSync(join(BETA, "NOTES.md"))).toBe(false);
  });

  it("dragging a row onto a folder moves the file (AC-M3-35)", async function () {
    // Pointer drags hang while the screen is locked; the rules are unit-tested (ExplorerTree.test.tsx).
    if (LOCKED) this.skip();
    // The file and the folder are neighbours in a folder of their own, so both rows fit in the short tree at once
    // (TASK-000093: see dragRows).
    mkdirSync(join(BETA, "drag/into"), { recursive: true });
    file("drag/drag-me.txt", "x");
    await refreshFiles(B);
    await row("drag").waitForExist({ timeout: 5_000 });
    await row("drag").click();
    await row("drag/drag-me.txt").waitForExist({ timeout: 5_000 });
    const [from, to] = await dragRows("drag/drag-me.txt", "drag/into");
    await browser.performActions([
      {
        type: "pointer",
        id: "mouse",
        parameters: { pointerType: "mouse" },
        actions: [
          { type: "pointerMove", origin: "viewport", x: from.x, y: from.y },
          { type: "pointerDown", button: 0 },
          ...[0.25, 0.5, 0.75, 1].map((f) => ({
            type: "pointerMove",
            origin: "viewport" as const,
            x: from.x + Math.round((to.x - from.x) * f) + (f < 1 ? 10 : 0),
            y: from.y + Math.round((to.y - from.y) * f),
            duration: 50,
          })),
          { type: "pointerUp", button: 0 },
        ],
      },
    ]);
    await browser.releaseActions();
    await browser.waitUntil(() => existsSync(join(BETA, "drag/into/drag-me.txt")), {
      timeout: 5_000,
      timeoutMsg: "the drag did not move drag-me.txt into drag/into",
    });
  });

  it("holding a dragged row over a collapsed folder opens it (AC-M3-35, TASK-000057)", async function () {
    if (LOCKED) this.skip();
    mkdirSync(join(BETA, "hover/hover-dir"), { recursive: true });
    file("hover/hover-dir/inside.txt", "x");
    file("hover/hover-me.txt", "x");
    await refreshFiles(B);
    await row("hover").waitForExist({ timeout: 5_000 });
    await row("hover").click();
    await row("hover/hover-me.txt").waitForExist({ timeout: 5_000 });
    await expect(row("hover/hover-dir")).toHaveAttribute("aria-expanded", "false");
    const [{ x, y }, { x: tx, y: ty }] = await dragRows("hover/hover-me.txt", "hover/hover-dir");
    await browser.performActions([
      {
        type: "pointer",
        id: "mouse",
        parameters: { pointerType: "mouse" },
        actions: [
          { type: "pointerMove", origin: "viewport", x, y },
          { type: "pointerDown", button: 0 },
          { type: "pointerMove", origin: "viewport", x: x + 10, y: y - 5, duration: 50 },
          { type: "pointerMove", origin: "viewport", x: tx, y: ty, duration: 100 },
          // Held over the folder for longer than its open delay (~0.6 s).
          { type: "pause", duration: 1_200 },
          { type: "pointerMove", origin: "viewport", x: tx + 1, y: ty, duration: 20 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ]);
    await browser.releaseActions();
    await expect(row("hover/hover-dir")).toHaveAttribute("aria-expanded", "true", { wait: 5_000 });
    await browser.waitUntil(() => existsSync(join(BETA, "hover/hover-dir/hover-me.txt")), {
      timeout: 5_000,
      timeoutMsg: "the drop did not move hover-me.txt into hover/hover-dir",
    });
  });

  it("Open in terminal types cd into an idle lower shell, and refuses while it is busy (AC-M3-37)", async () => {
    await menuOn("src");
    await $("[role='menuitem']=Open in terminal").click();
    await $(`${B} [data-terminal-role='personal'] .terminal__xterm`).click();
    for (const ch of "pwd > where.txt") await browser.keys([ch]);
    await browser.keys(["Enter"]);
    await browser.waitUntil(() => existsSync(join(BETA, "src/where.txt")), {
      timeout: 5_000,
      timeoutMsg: "the shell did not change to src",
    });
    expect(readFileSync(join(BETA, "src/where.txt"), "utf8").trim()).toBe(join(BETA, "src"));
    // Busy: a long-running job (the backend checks the foreground process when asked) — nothing may be typed into
    // it (F-M3-T-04: a short job could end before the menu steps and turn the check into a race).
    for (const ch of "sleep 60") await browser.keys([ch]);
    await browser.keys(["Enter"]);
    await browser.pause(500); // the shell starts the job
    await menuOn("src");
    await $("[role='menuitem']=Open in terminal").click();
    const notices = async () =>
      (await $$(".notice__text").map((n) => n.getProperty("textContent"))).map(String);
    await browser.waitUntil(async () => (await notices()).some((t) => t.includes("busy")), {
      timeout: 5_000,
      timeoutMsg: "no busy notice",
    });
    // Stop the job; the shell is still in src (no cd was typed).
    await $(`${B} [data-terminal-role='personal'] .terminal__xterm`).click();
    await browser.keys(["Control", "c"]);
    for (const ch of "pwd > still.txt") await browser.keys([ch]);
    await browser.keys(["Enter"]);
    await browser.waitUntil(() => existsSync(join(BETA, "src/still.txt")), {
      timeout: 5_000,
      timeoutMsg: "the shell did not answer after the job",
    });
    expect(readFileSync(join(BETA, "src/still.txt"), "utf8").trim()).toBe(join(BETA, "src"));
  });

  it("a restart restores the open file tabs, their modes, the active tab and the recents; a missing file is dropped with a notice; untitled documents are not kept (AC-M3-27)", async () => {
    file("restore/temp.md", "# Temp\n");
    file("restore/edited.md", "# Edited\n");
    file("restore/long.txt", Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join("\n"));
    file(
      "restore/long.md",
      Array.from({ length: 120 }, (_, i) => `## Section ${i + 1}\n\nText ${i + 1}.\n`).join("\n"),
    );
    await refreshFiles(B);
    await row("restore").waitForExist({ timeout: 5_000 });
    await row("restore").click();
    // The folder's rows render after the click (waited for: a slow CI runner double-clicked before they existed).
    await row("restore/long.txt").waitForExist({ timeout: 5_000 });
    // Double clicks: kept tabs, not one preview tab replaced by the next (REQ-DOC-18).
    // Scrolled into the middle: a text View and a Markdown preview (scroll per tab, F-T-M3-13-02).
    await doubleClick(row("restore/long.txt"));
    await $(`${B} [aria-label='Contents of long.txt']`).waitForExist({ timeout: 5_000 });
    await browser.execute(() => {
      const s = document.querySelector<HTMLElement>("[aria-label='beta'] .cm-scroller")!;
      s.scrollTop = 3000;
      s.dispatchEvent(new Event("scroll"));
    });
    await doubleClick(row("restore/long.md"));
    await $(`${B} [aria-label='Preview of long.md (editable)']`).waitForExist({ timeout: 5_000 });
    await browser.execute(() => {
      // The editable preview scrolls in its content box, around the editor.
      const p = document
        .querySelector("[aria-label='Preview of long.md (editable)']")!
        .closest<HTMLElement>(".md-preview__content")!;
      p.scrollTop = 4000;
      p.dispatchEvent(new Event("scroll"));
    });
    await doubleClick(row("restore/temp.md"));
    // A Markdown tab in Edit, set up here (not by an earlier step, F-M3-T-12).
    await doubleClick(row("restore/edited.md"));
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await browser.keys(["Control", "n"]); // an untitled document: never saved to project.json
    await expect($(`${B} [role='tab'][data-doc-id^='/untitled/']`)).toExist();
    await doubleClick(row("guide.md"));
    await expect($(`${B} [role='tab'][data-doc-id='guide.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const projectJson = () =>
      JSON.parse(readFileSync(join(BETA, ".kodare/project.json"), "utf8")) as {
        documents: {
          tabs: { path: string; mode: string; scrollTop: number }[];
          active: number | null;
        };
        quickOpen: { recents: string[] };
      };
    await browser
      .waitUntil(
        () => {
          const d = projectJson().documents;
          const scrolled = (p: string) => (d.tabs.find((t) => t.path === p)?.scrollTop ?? 0) > 0;
          return (
            d.tabs.some((t) => t.path === "restore/temp.md") &&
            d.tabs[d.active ?? -1]?.path === "guide.md" &&
            scrolled("restore/long.txt") &&
            scrolled("restore/long.md")
          );
        },
        { timeout: 10_000, timeoutMsg: "the open tabs were not saved to project.json" },
      )
      .catch((e: unknown) => {
        throw new Error(`${String(e)}: ${JSON.stringify(projectJson().documents)}`);
      });
    const before = projectJson();
    expect(before.documents.tabs.some((t) => t.path.includes("untitled"))).toBe(false);
    expect(before.documents.tabs.find((t) => t.path === "restore/edited.md")?.mode).toBe("edit");
    expect(before.quickOpen.recents[0]).toBe("guide.md");
    // The file is gone from its path before the restart (moved away, not deleted).
    renameSync(join(BETA, "restore/temp.md"), join(BETA, "restore/temp.moved"));

    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [] },
    } as WebdriverIO.Capabilities);
    await $("#app-root").waitForExist({ timeout: 10_000 });
    if (String(await $(".tab--active .tab__label").getProperty("textContent")) !== "beta") {
      await $$(".tab__label")[1]!.click();
    }
    await expect($(`${B} [role='tab'][data-doc-id='guide.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const restored = await browser.execute(() =>
      [...document.querySelectorAll("[aria-label='beta'] [role='tab'][data-doc-id]")].map((t) =>
        t.getAttribute("data-doc-id"),
      ),
    );
    // Settings (opened by an earlier step) is restored too, but as the panel's own tab, not in the row (D-095).
    expect(restored).toEqual(
      before.documents.tabs
        .filter((t) => (t as { view?: string }).view !== "settings")
        .map((t) => t.path)
        .filter((p) => p !== "restore/temp.md"),
    );
    await expect($(`${B} [role='tab'][data-doc-id^='/untitled/']`)).not.toExist();
    const notices = (await $$(".notice__text").map((n) => n.getProperty("textContent"))).map(
      String,
    );
    expect(notices).toContain("beta: closed tabs of files that no longer exist: restore/temp.md");
    // The recents came back: an empty Ctrl+P lists the most recent file first.
    await browser.keys(["Control", "p"]);
    await expect(
      $("[role='dialog'][aria-label='Quick open'] [role='option']:first-child .quick-open__name"),
    ).toHaveText("guide.md");
    // The restored Markdown tab kept its mode (Edit). Activated through the palette: tabs scrolled out of the bar
    // cannot be clicked through WebDriver.
    for (const ch of "edited.md") await browser.keys([ch]);
    await browser.keys(["Enter"]);
    await expect($(`${B} [role='tab'][data-doc-id='restore/edited.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect($(`${B} .documents__modes`).$("button=Edit")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Scroll positions came back (F-T-M3-13-02): the text View and the preview open where they were.
    const openByPalette = async (name: string) => {
      await browser.keys(["Control", "p"]);
      for (const ch of name) await browser.keys([ch]);
      await browser.keys(["Enter"]);
    };
    await openByPalette("long.txt");
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const s = document.querySelector<HTMLElement>("[aria-label='beta'] .cm-scroller");
          if (!s) return false;
          const top = s.getBoundingClientRect().top;
          const first = [...s.querySelectorAll(".cm-line")].find(
            (l) => l.getBoundingClientRect().bottom > top,
          );
          return Number(first?.textContent?.replace("line ", "") ?? 0) > 50;
        }),
      { timeout: 5_000, timeoutMsg: "the text view did not open at its saved position" },
    );
    await openByPalette("long.md");
    await browser.waitUntil(
      () =>
        browser.execute(
          () =>
            (document
              .querySelector("[aria-label='Preview of long.md (editable)']")
              ?.closest(".md-preview__content")?.scrollTop ?? 0) > 1000,
        ),
      { timeout: 5_000, timeoutMsg: "the preview did not open at its saved position" },
    );
  });
});
