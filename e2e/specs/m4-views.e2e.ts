// M4 end-to-end coverage of the views and files added late in M4 (T-M4-09): JavaScript formatted in View (T-M4-13,
// AC-M4-20), the PDF view and image modes (T-M4-14, AC-M4-21), backups before every save and "Restore backup…"
// (T-M4-16, AC-M4-24) and the worklog README created on project open (T-M4-15, AC-M4-22). Claude Code never runs in
// the tests (wdio.conf.ts), so its resume line and the save-status close (AC-M4-22, -23) are unit-tested and manual.
//
// The app starts with alpha and beta (wdio.conf.ts); this spec works in beta's `views/` folder and restarts with gamma
// at the end.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { doubleClick, LOCKED, refreshFiles } from "../helpers";
import { E2E_APPLICATION, E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const GAMMA = E2E_PROJECTS[2]!;
const B = "[aria-label='beta']";
const TREE = `${B} [role='tree'][aria-label='Files']`;
const row = (path: string) => $(`${TREE} [data-path='${path}']`);
const tab = (path: string) => $(`${B} [role='tab'][data-doc-id='${path}']`);
const contents = (title: string) => $(`${B} .cm-content[aria-label='Contents of ${title}']`);

function file(root: string, rel: string, content: string | Buffer = "") {
  const path = join(root, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

/** A PDF with one page per text, each with that line of text (Helvetica), with a correct cross-reference table. */
function pdf(...texts: string[]): Buffer {
  // Objects: 1 catalog, 2 pages, 3 font, then per page its page object and its content stream.
  const kids = texts.map((_, i) => `${4 + 2 * i} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${texts.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...texts.flatMap((text, i) => {
      const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + 2 * i} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
    }),
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) out += `${String(at).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** A 1×1 PNG (one red pixel). */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);

async function open(path: string) {
  await row(path).waitForExist({ timeout: 5_000 });
  await doubleClick(row(path));
  await tab(path).waitForExist({ timeout: 5_000 });
}

describe("M4 views, backups and the worklog", () => {
  before(async () => {
    file(BETA, "views/keep.txt", "keep\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await refreshFiles(B);
    await row("views").waitForExist({ timeout: 10_000 });
    await row("views").click(); // expanded: watched
    await row("views/keep.txt").waitForExist({ timeout: 5_000 });
    await browser.pause(600);
  });

  it("minified JavaScript shows formatted in View, as written on request and in Edit; the file is unchanged (AC-M4-20)", async () => {
    const minified = "function add(a,b){if(a){return a+b}else{return b}}const total=add(1,2);\n";
    file(BETA, "views/min.js", minified);
    await open("views/min.js");
    const group = $(`${B} [role='group'][aria-label='JavaScript view']`);
    await group.waitForExist({ timeout: 5_000 });
    await expect(group.$("button=Formatted")).toHaveAttribute("aria-pressed", "true");
    const lines = () => contents("min.js").$$(".cm-line").length;
    await browser.waitUntil(async () => (await lines()) > 3, {
      timeout: 10_000,
      timeoutMsg: "the JavaScript was not shown formatted",
    });
    // The formatted lines are not the file's: no line numbers (TASK-000101).
    await expect($(`${B} .cm-lineNumbers`)).not.toExist();
    // As written: the file's one line (and the empty line after its newline), numbered.
    await group.$("button=As written").click();
    await browser.waitUntil(async () => (await lines()) === 2, {
      timeout: 5_000,
      timeoutMsg: "As written did not show the one line",
    });
    await expect($(`${B} .cm-lineNumbers`)).toExist();
    await group.$("button=Formatted").click();
    await browser.waitUntil(async () => (await lines()) > 3, { timeout: 5_000 });
    // Edit shows the file as written.
    await $(`${B} .documents__modes`).$("button=Edit").click();
    await browser.waitUntil(async () => (await lines()) === 2, {
      timeout: 5_000,
      timeoutMsg: "Edit did not show the file as written",
    });
    expect(readFileSync(join(BETA, "views/min.js"), "utf8")).toBe(minified);
    // A syntax error: the code as written, with a note.
    file(BETA, "views/broken.js", "function (a { return a\n");
    await open("views/broken.js");
    await expect($(`${B} [role='group'][aria-label='JavaScript view'] [role='status']`)).toHaveText(
      expect.stringContaining("Could not format"),
      { wait: 10_000 },
    );
    await expect(contents("broken.js")).toHaveText(expect.stringContaining("function (a {"));
  });

  it("a PDF shows its pages with page number, zoom and selectable text; a damaged one shows a note; images get their modes (AC-M4-21)", async () => {
    file(BETA, "views/doc.pdf", pdf("Hello from Kodare"));
    await open("views/doc.pdf");
    const bar = $(`${B} [role='toolbar'][aria-label='PDF']`);
    await expect(bar.$(".documents__pdf-page-field")).toHaveValue("1", { wait: 15_000 });
    await expect(bar.$(".documents__pdf-page")).toHaveText(expect.stringContaining("of 1"));
    await expect($(`${B} .documents__modes`)).not.toExist(); // no mode bar, no Edit
    const pages = $(`${B} [aria-label='Pages of doc.pdf']`);
    // Pages (and their text) are drawn when they come into view: a locked screen paints nothing (D-048).
    if (!LOCKED)
      await browser.waitUntil(async () => (await pages.getText()).includes("Hello from Kodare"), {
        timeout: 15_000,
        timeoutMsg: "the PDF's text layer did not show its text",
      });
    const zoom = bar.$(".documents__pdf-zoom");
    const before = await zoom.getText();
    await bar.$("button[aria-label='Zoom in']").click();
    await browser.waitUntil(async () => (await zoom.getText()) !== before, {
      timeout: 5_000,
      timeoutMsg: "Zoom in did not change the zoom",
    });
    await expect(bar.$("button=Fit width")).toHaveAttribute("aria-pressed", "false");
    // Damaged.
    file(BETA, "views/bad.pdf", "this is not a PDF\n");
    await open("views/bad.pdf");
    await expect($(`${B} [aria-label='Pages of bad.pdf'] [role='alert']`)).toHaveText(
      expect.stringContaining("bad.pdf cannot be shown"),
      { wait: 15_000 },
    );
    // An SVG offers Image / Edit; a PNG has no modes.
    file(
      BETA,
      "views/dot.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="4"/></svg>\n',
    );
    file(BETA, "views/dot.png", PNG);
    await open("views/dot.svg");
    const modes = $(`${B} .documents__modes`);
    await expect(modes.$("button=Image")).toHaveAttribute("aria-pressed", "true");
    await expect(modes.$("button=Edit")).toExist();
    await open("views/dot.png");
    await expect($(`${B} .documents__modes`)).not.toExist();
  });

  it("a ;-separated CSV is split by ;, images zoom and name their size, a PDF goes to a page and zooms by keys (T-INV-67)", async () => {
    // CSV: the separator is found in the file (DOC-22).
    file(BETA, "views/excel.csv", "namn;pris\r\nÄpple;12,50\r\nPäron;9\r\n");
    await open("views/excel.csv");
    const table = $(`${B} [role='region'][aria-label='Table of excel.csv']`);
    await table.waitForExist({ timeout: 5_000 });
    await expect(table.$$("th")).toBeElementsArrayOfSize(2);
    await expect($(`${B} [role='group'][aria-label='Table'] select`)).toHaveValue(";");
    // Image: size, zoom by the bar and by keys on the focused area (DOC-24).
    await open("views/dot.png");
    const image = $(`${B} [role='group'][aria-label='Image']`);
    await expect(image.$(".documents__image-size")).toHaveText("1 × 1 px · 1 KB", { wait: 10_000 });
    const imageZoom = image.$(".documents__image-zoom");
    await expect(imageZoom).toHaveText("100%");
    await image.$("button[aria-label='Zoom in']").click();
    await expect(imageZoom).toHaveText("125%");
    await browser.execute(() =>
      (document.querySelector("[aria-label='Image of dot.png']") as HTMLElement).focus(),
    );
    await browser.keys(["+"]);
    await expect(imageZoom).toHaveText("156%");
    await browser.keys(["0"]);
    await expect(imageZoom).toHaveText("100%");
    await expect(image.$("button=Fit")).toHaveAttribute("aria-pressed", "true");
    // PDF: go to a page; + zooms while the pages have the focus (DOC-25).
    file(
      BETA,
      "views/five.pdf",
      pdf("Page one", "Page two", "Page three", "Page four", "Page five"),
    );
    await open("views/five.pdf");
    const bar = $(`${B} [role='toolbar'][aria-label='PDF']`);
    const field = bar.$(".documents__pdf-page-field");
    await expect(bar.$(".documents__pdf-page")).toHaveText(expect.stringContaining("of 5"), {
      wait: 15_000,
    });
    // Replace the page number (a click alone puts the caret after "1": "13" would clamp to 5).
    await field.click();
    await browser.keys(["Control", "a"]);
    await browser.keys(["3", "Enter"]);
    await expect(field).toHaveValue("3");
    const pages = $(`${B} [aria-label='Pages of five.pdf']`);
    await browser.waitUntil(async () => Number(await pages.getProperty("scrollTop")) > 0, {
      timeout: 5_000,
      timeoutMsg: "going to page 3 did not scroll",
    });
    const zoom = bar.$(".documents__pdf-zoom");
    const before = await zoom.getText();
    await browser.execute(() =>
      (document.querySelector("[aria-label='Pages of five.pdf']") as HTMLElement).focus(),
    );
    await browser.keys(["+"]);
    await browser.waitUntil(async () => (await zoom.getText()) !== before, {
      timeout: 5_000,
      timeoutMsg: "+ on the pages did not zoom",
    });
    await expect(field).toHaveValue("3"); // the place is kept across the zoom
    await browser.keys(["0"]);
    await expect(bar.$("button=Fit width")).toHaveAttribute("aria-pressed", "true");
  });

  it("every save backs up the previous version; Restore backup… loads one as unsaved changes (AC-M4-24)", async () => {
    file(BETA, "views/notes.txt", "v1\n");
    await open("views/notes.txt");
    await $(`${B} .documents__modes`).$("button=Edit").click();
    const content = contents("notes.txt");
    for (const add of ["a", "b"]) {
      await content.click();
      await browser.keys(["Control", "End"]);
      await browser.keys([add]);
      await browser.keys(["Control", "s"]);
      await expect(tab("views/notes.txt")).toHaveAttribute("aria-label", "notes.txt", {
        wait: 5_000,
      });
    }
    expect(readFileSync(join(BETA, "views/notes.txt"), "utf8")).toBe("v1\nab");
    // Private: the folder 0700, each backup 0600 (the app's runtime folder is the spec's, wdio.conf.ts).
    const base = join(E2E_TMP, "run/kodare-backups");
    expect(statSync(base).mode & 0o777).toBe(0o700);
    const backups = readdirSync(base, { recursive: true, withFileTypes: true }).filter(
      (e) => e.isFile() && e.name.endsWith(".bak"),
    );
    expect(backups.length).toBe(2);
    for (const b of backups) expect(statSync(join(b.parentPath, b.name)).mode & 0o777).toBe(0o600);
    // The tab menu (Shift+F10 on the focused tab).
    await tab("views/notes.txt").click();
    await browser.keys(["Shift", "F10"]);
    await $("[role='menuitem']=Restore backup…").click();
    // Queried afresh each time: the list arrives after the dialog opens.
    const choices = () => $("[role='radiogroup'][aria-label='Backups']").$$("input[type='radio']");
    await browser.waitUntil(async () => (await choices().length) === 2, {
      timeout: 5_000,
      timeoutMsg: "expected two backups (one per save)",
    });
    expect(await choices()[0]!.isSelected()).toBe(true); // newest first
    await choices()[1]!.click(); // the oldest: "v1"
    await $("[role='dialog']").$("button=Restore").click();
    await expect(tab("views/notes.txt")).toHaveAttribute(
      "aria-label",
      "notes.txt, unsaved changes",
    );
    await expect(content).toHaveText("v1");
    expect(readFileSync(join(BETA, "views/notes.txt"), "utf8")).toBe("v1\nab"); // only Save writes it
    // Ctrl+S right away: the focus is back on the tab, not on the page body.
    await browser.keys(["Control", "s"]);
    await expect(tab("views/notes.txt")).toHaveAttribute("aria-label", "notes.txt", {
      wait: 5_000,
    });
    expect(readFileSync(join(BETA, "views/notes.txt"), "utf8")).toBe("v1\n");
  });

  it("a failed backup asks; Save without backup saves once after the confirmation, Cancel keeps the file (AC-M4-29)", async () => {
    // The backup folder opened to others: Kodare refuses it, so the backup fails (T-P10-03, D-144).
    const base = join(E2E_TMP, "run/kodare-backups");
    chmodSync(base, 0o755);
    try {
      const content = contents("notes.txt");
      await content.click();
      await browser.keys(["Control", "End"]);
      await browser.keys(["c"]);
      await browser.keys(["Control", "s"]);
      const ask = $("[role='alertdialog']");
      await ask.waitForExist({ timeout: 5_000 });
      await expect(ask).toHaveText(expect.stringContaining("Save notes.txt without a backup?"));
      await expect(ask).toHaveText(expect.stringContaining("no copy"));
      await ask.$("button=Cancel").click();
      await ask.waitForExist({ reverse: true, timeout: 5_000 });
      expect(readFileSync(join(BETA, "views/notes.txt"), "utf8")).toBe("v1\n");
      await expect(tab("views/notes.txt")).toHaveAttribute(
        "aria-label",
        "notes.txt, unsaved changes",
      );
      await content.click();
      await browser.keys(["Control", "s"]);
      await ask.waitForExist({ timeout: 5_000 });
      await ask.$("button=Save without backup").click();
      await expect(tab("views/notes.txt")).toHaveAttribute("aria-label", "notes.txt", {
        wait: 5_000,
      });
      expect(readFileSync(join(BETA, "views/notes.txt"), "utf8")).toBe("v1\nc");
    } finally {
      chmodSync(base, 0o700);
    }
  });

  it("opening a project creates the worklog README and a missing worklog in its AI workspace, never rewriting an existing one (AC-M4-22, D-118)", async () => {
    // beta, opened at start with an (empty) AI workspace: both created.
    const readme = readFileSync(join(BETA, "workspace/worklog/README.md"), "utf8");
    expect(readme.startsWith("<!-- Kodare template worklog-README")).toBe(true);
    expect(readFileSync(join(BETA, "workspace/worklog/worklog.md"), "utf8")).toContain(
      "## Current state",
    );
    // gamma has a worklog of its own and an unrelated file: only the README is added.
    const mine = "# Worklog\n\n## Current state\n\n- Mine, not Kodare's.\n";
    file(GAMMA, "workspace/worklog/worklog.md", mine);
    file(GAMMA, "workspace/notes.md", "untouched\n");
    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [GAMMA] },
    } as WebdriverIO.Capabilities);
    await $("#app-root").waitForExist({ timeout: 10_000 });
    await browser.waitUntil(() => existsSync(join(GAMMA, "workspace/worklog/README.md")), {
      timeout: 10_000,
      timeoutMsg: "gamma's worklog README was not created",
    });
    expect(readFileSync(join(GAMMA, "workspace/worklog/worklog.md"), "utf8")).toBe(mine);
    expect(readFileSync(join(GAMMA, "workspace/notes.md"), "utf8")).toBe("untouched\n");
  });
});
