// M7 end-to-end coverage (T-M7-07): the Decision Inbox UI against decisions Claude Code's side creates with the real
// `kodare-decision` of the same build, run from outside the app (as Claude Code runs it in a terminal), in beta's AI
// workspace (`workspace/`, inside the project; KODARE_AIWS names it, the current folder is beta's root).
//
// - The widget, its badges and the notice for a new decision (AC-M7-01, -02); `kodare-decision list` opens no window.
// - TASK-000052: the Decisions tab beside Workspace lists it with the badge and opens it; the widget stays.
// - The mouse path through every question type, the confirmation, Answered at once, the Activity line, a correction
//   (two versions, both "Answered in Kodare") (AC-M7-03, -04, -06, -10); hostile decision text stays inert (AC-M7-07).
// - The keyboard-only path through a multi-question decision, with no pointer event and a visible focus ring
//   (AC-M7-09).
// - An external answer ("External"), and one written while the form is open (refused, the file untouched) (AC-M7-06).
// - A `decision:` tab restored after a restart and updated by the watcher: withdrawn, superseded (AC-M7-08, -03).
// - Protocol files are read-only in the editor (T-M6-08).
// - Auto mode: the level set in Settings; a proposal counts down in the decision, the widget and a notice; Pause stops
//   it for good; a short countdown left alone commits it ("Answered automatically by Claude Code") (AC-M7-13).
// - The Inbox window: opened from the widget, follows the project tab, offers only open projects, narrow mode, an
//   answer there updates the main window's badge, a file link opens in the main window's Documents, an unsent answer
//   is named in the main window's close question and closing the window asks first (AC-M7-11, -12; D-188).
//
// Screenshots of the states (for the UI review) go to $E2E_SHOTS when it is set. The app starts with alpha and beta
// (wdio.conf.ts), on a fresh temporary folder.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { E2E_APPLICATION, E2E_DECISION_CLI, E2E_PROJECTS, E2E_TMP } from "../paths";
import { expectSaved, showLeftTab } from "../helpers";

const [ALPHA, BETA] = [E2E_PROJECTS[0]!, E2E_PROJECTS[1]!];
const B = "[aria-label='beta']";
const AIWS = join(BETA, "workspace");
const DIR = join(AIWS, "decisions");
const DRAFTS = join(E2E_TMP, "drafts");
const SHOTS = process.env.E2E_SHOTS;

/** Runs the decision CLI as Claude Code would: in beta's root, KODARE_AIWS set, Kodare's config folder. */
function cli(args: string[], input?: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: join(E2E_TMP, "home"),
    XDG_CONFIG_HOME: join(E2E_TMP, "config"),
    XDG_DATA_HOME: join(E2E_TMP, "data"),
    XDG_STATE_HOME: join(E2E_TMP, "state"),
    KODARE_AIWS: AIWS,
  };
  delete env.DBUS_SESSION_BUS_ADDRESS;
  const res = spawnSync(E2E_DECISION_CLI, args, { cwd: BETA, env, input, encoding: "utf8" });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

/** Creates a decision from a draft (`kodare-decision new`); its ID. */
function create(name: string, yaml: string): string {
  mkdirSync(DRAFTS, { recursive: true });
  const file = join(DRAFTS, `${name}.yaml`);
  writeFileSync(file, yaml);
  const res = cli(["new", file]);
  if (res.status !== 0) throw new Error(`kodare-decision new ${name}: ${res.stderr}${res.stdout}`);
  const id = /DEC-\d{6}/.exec(res.stdout)?.[0];
  if (!id) throw new Error(`no decision ID in: ${res.stdout}`);
  return id;
}

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

async function shot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await browser.saveScreenshot(join(SHOTS, `final-${name}.png`));
}

const widget = () => $(`${B} section.widget[aria-labelledby$='-decisions-title']`);
const row = (id: string) => $(`${B} [data-decision-row='${id}']`);
const doc = () => $(`${B} .decision__doc`);
const question = (id: string) => $(`${B} .decision-form section[data-question='${id}']`);
const tab = (id: string) => $(`${B} [role='tab'][data-doc-id='/view/decision:${id}']`);
const notice = (id: string) => $(`[data-decision-notice='${id}']`);
/** A decision's row in the Inbox window's list (its title starts with the ID). */
const inboxRow = (id: string) =>
  $(
    `//section[contains(@class,'inbox__list')]//button[contains(@class,'decision-row')][.//span[contains(@class,'decision-row__title')][starts-with(normalize-space(.), '${id}')]]`,
  );

async function showWorkspace() {
  await $(`.tab__label[title='${BETA}']`).click();
  await $(B).$("button=Workspace").click();
  await widget().waitForDisplayed({ timeout: 10_000 });
}

/** Dismisses a decision's notice (it would cover the lower right of the window). */
async function dismiss(id: string) {
  const n = notice(id);
  if (await n.isExisting()) await n.$(".notice__dismiss").click();
  await n.waitForExist({ reverse: true, timeout: 5_000 });
}

/** Opens a decision from the widget with the mouse and waits for its view. */
async function openFromWidget(id: string) {
  await showWorkspace();
  await row(id).click();
  await expect(tab(id)).toHaveAttribute("aria-selected", "true", { wait: 10_000 });
  await expect(doc().$(".decision__id")).toHaveText(id, { wait: 10_000 });
}

/** The decision's status pill (a blocking decision also has a "Blocking work" pill until it is answered). */
const pill = () => doc().$(".decision__badges .decision-pill:not(.decision-pill--blocking)");

const HEADER = `schema_version: 1
category: product
`;

/** Every question type; hostile text in the description (AC-M7-07); a project file to link to. */
const MOUSE = `${HEADER}title: Export format for reports
priority: normal
blocking: []
context:
  description: |
    Reports need an export format. <script>window.pwned = 1</script>
    <img src="http://127.0.0.1:9/pixel.png"> <b onmouseover="window.pwned = 2">bold?</b>
    [click me](javascript:window.pwned=3) and ![remote](http://127.0.0.1:9/x.png)
  why_human_input: The format is visible to users.
  impact: Decides the exporter (T-42).
  files:
    - path: README.md
      line: 1
      note: where the format is described
questions:
  - id: format
    header: Format
    prompt: Which file format should exported reports use?
    type: single
    options:
      - id: json
        label: JSON
        description: Easy to read back; larger files.
      - id: csv
        label: CSV
  - id: targets
    header: Targets
    prompt: Where may reports be exported to?
    type: multiple
    min_select: 1
    max_select: 2
    options:
      - { id: disk, label: Local disk }
      - { id: clipboard, label: Clipboard }
      - { id: email, label: E-mail draft }
  - id: compress
    header: Compress
    prompt: Compress exports larger than 1 MiB?
    type: yes_no
  - id: naming
    header: File name
    prompt: How should exported files be named?
    type: text
    max_length: 200
  - id: notes
    header: Notes
    prompt: Anything else the exporter should know?
    type: text
    multiline: true
    required: false
recommendation:
  - question_id: format
    option_ids: [json]
    rationale: Round-trips without loss.
`;

const KEYBOARD = `${HEADER}title: Colour scheme of the report view
priority: blocking
blocking: [T-7]
context:
  description: The report view needs colours.
  why_human_input: A matter of taste.
  impact: The theme (T-7).
questions:
  - id: colour
    header: Colour
    prompt: Which accent colour?
    type: single
    options:
      - { id: red, label: Red }
      - { id: blue, label: Blue }
      - { id: green, label: Green }
  - id: extras
    header: Extras
    prompt: Which extras?
    type: multiple
    min_select: 1
    options:
      - { id: grid, label: Grid lines }
      - { id: zebra, label: Zebra rows }
      - { id: totals, label: Totals row }
  - id: dark
    header: Dark
    prompt: Also a dark variant?
    type: yes_no
  - id: name
    header: Name
    prompt: What is the theme called?
    type: text
`;

/** A one-question decision (titles vary). */
const simple = (title: string, files = "") => `${HEADER}title: ${title}
priority: normal
blocking: []
context:
  description: A small choice.
  why_human_input: Yours to decide.
  impact: Little.${files}
questions:
  - id: pick
    header: Pick
    prompt: Which one?
    type: single
    options:
      - { id: one, label: One }
      - { id: two, label: Two }
recommendation:
  - question_id: pick
    option_ids: [one]
    rationale: Simpler.
`;

const PROPOSAL = `answers:
  - question_id: pick
    option_ids: [one]
rationale: The recommendation.
`;

/** An answer file as another machine (or a person) would write it. */
const externalAnswer = (id: string, file: string) => `schema_version: 1
decision_id: ${id}
decision_sha256: ${sha256(file)}
answered_at: 2026-11-28T15:20:41+01:00
answer_version: 1
answered_by: user
answers:
  - question_id: pick
    option_ids: [two]
`;

const ids: Record<string, string> = {};

describe("M7 Decision Inbox", () => {
  before(async () => {
    writeFileSync(join(BETA, "README.md"), "# Beta\n\nReports are exported as …\n");
    await showWorkspace();
  });

  afterEach(async function () {
    if (SHOTS && this.currentTest?.state === "failed")
      await browser.saveScreenshot(join(SHOTS, "failed.png")).catch(() => undefined);
  });

  it("without a decisions folder the widget offers to initialize it; empty, it shows no badge (AC-M7-02)", async () => {
    await widget().$("button=Create folders").click();
    await expect(widget()).toHaveText(expect.stringContaining("No open decisions in beta"), {
      wait: 10_000,
    });
    expect(existsSync(join(DIR, "README.md")) || existsSync(DIR)).toBe(true);
    await expect($(`${B} [data-testid='decision-badge']`)).not.toExist();
    await expect($("[data-testid='decision-badge']")).not.toExist();
    await shot("widget-empty");
  });

  it("a decision from kodare-decision new is in the widget within 2 s with its fields, a badge and one notice; list opens no window (AC-M7-01)", async () => {
    const handles = await browser.getWindowHandles();
    ids.mouse = create("mouse", MOUSE);
    expect(ids.mouse).toBe("DEC-000001");
    await row(ids.mouse).waitForExist({ timeout: 2_000 });
    // textContent: WebKit's WebDriver returns no visible text for a span inside a <button>.
    const text = String(await row(ids.mouse).getProperty("textContent"));
    expect(text).toContain("Export format for reports");
    expect(text).toContain("Product");
    expect(text).toContain("4 questions to answer");
    expect(text).toContain("just now");
    await expect(widget()).toHaveText(expect.stringContaining("1 decision waiting for you"));
    // The badges: the Workspace tab and the project tab.
    await expect(
      $$(`[data-testid='decision-badge'][aria-label='1 decision waiting for you']`),
    ).toBeElementsArrayOfSize({ gte: 1 });
    await expect(notice(ids.mouse)).toHaveText(
      expect.stringContaining("DEC-000001 needs your decision"),
      { wait: 5_000 },
    );
    await shot("notice");
    // The CLI only reads: no window opens or comes forward (AC-M6-09 amendment).
    const list = cli(["list", "--pending"]);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain("DEC-000001");
    expect(await browser.getWindowHandles()).toEqual(handles);
    // As from an ordinary terminal (no KODARE_* variables; the project is found from the folder): the list, no
    // window, no project opened (AC-M6-09, TASK-000057).
    const tabs = await $$(".tab__label").length;
    const plain = (cwd: string) => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: join(E2E_TMP, "home"),
        XDG_CONFIG_HOME: join(E2E_TMP, "config"),
      };
      for (const k of Object.keys(env)) if (k.startsWith("KODARE_")) delete env[k];
      delete env.DBUS_SESSION_BUS_ADDRESS;
      return spawnSync(E2E_DECISION_CLI, ["list"], { cwd, env, encoding: "utf8" });
    };
    const found = plain(BETA);
    expect(found.status).toBe(0);
    expect(found.stdout).toContain("DEC-000001");
    // In a folder without .kodare/: refused with the reason, and no .kodare/ is created.
    // Outside every project: under E2E_TMP (inside this repository, which has a .kodare/ of its own since DEC-000050)
    // the walk up would find the repository's AI workspace.
    const bare = mkdtempSync(join(tmpdir(), "kodare-no-project-"));
    const refused = plain(bare);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr.length).toBeGreaterThan(0);
    expect(existsSync(join(bare, ".kodare"))).toBe(false);
    await browser.pause(500);
    expect(await browser.getWindowHandles()).toEqual(handles);
    expect(await $$(".tab__label").length).toBe(tabs);
    await dismiss(ids.mouse);
  });

  it("the Decisions tab beside Workspace lists the decision with the badge and opens it; the widget stays (TASK-000052)", async () => {
    const leftTab = (name: string) =>
      $(`${B} [role='tablist'][aria-label='Explorer'] [role='tab'][id$='-${name}']`);
    const panel = () => $(`${B} [role='tabpanel'][id$='-decisions']`);
    await expect(leftTab("decisions")).toExist({ wait: 5_000 });
    // At the default width the fourth tab may sit in the row's ⌄ menu (TASK-000109); selected, it is in the row.
    await showLeftTab(B, "Decisions");
    await expect(leftTab("decisions")).toBeDisplayed();
    await expect(leftTab("decisions").$("[data-testid='decision-badge']")).toHaveText("1");
    const tabRow = panel().$(`[data-decision-row='${ids.mouse}']`);
    await expect(tabRow).toBeDisplayed({ wait: 5_000 });
    await expect(panel().$("button=Open Decision Inbox window")).toBeDisplayed();
    await shot("decisions-tab");
    await tabRow.click();
    await expect(tab(ids.mouse)).toHaveAttribute("aria-selected", "true", { wait: 10_000 });
    // The widget in the Workspace tab stays.
    await showWorkspace();
    await expect(row(ids.mouse)).toBeDisplayed();
  });

  it("the decision view shows the fields, the file link and the recommendation, and hostile text stays inert (AC-M7-04, -07)", async () => {
    await openFromWidget(ids.mouse);
    await expect(doc().$(".decision__title")).toHaveText("Export format for reports");
    expect(String(await doc().$("button.decision__file").getProperty("textContent"))).toBe(
      "README.md:1",
    );
    await expect(question("format").$(".decision-rec")).toHaveText(
      expect.stringContaining("Round-trips without loss."),
    );
    // Not pre-selected (AC-M7-05).
    await expect(question("format").$("[role='radio'][aria-checked='true']")).not.toExist();
    // Decision text is rendered into shadow roots (DecisionMarkdown): every element, in them too.
    const inert = await browser.execute(() => {
      const all: Element[] = [];
      let text = "";
      const walk = (root: ParentNode) => {
        for (const e of root.querySelectorAll("*")) {
          all.push(e);
          if (e.shadowRoot) {
            text += e.shadowRoot.textContent ?? "";
            walk(e.shadowRoot);
          }
        }
      };
      walk(document.querySelector("[aria-label='beta'] .decision__doc")!);
      return {
        shadows: all.filter((e) => e.shadowRoot).length,
        scripts: all.filter((e) => e.tagName === "SCRIPT").length,
        images: all.filter((e) => e.tagName === "IMG").length,
        handlers: all.filter((e) => [...e.attributes].some((a) => a.name.startsWith("on"))).length,
        jsLinks: all.filter((e) => /^\s*javascript:/i.test(e.getAttribute("href") ?? "")).length,
        pwned: (window as unknown as { pwned?: number }).pwned ?? null,
        text,
      };
    });
    expect(inert.shadows).toBeGreaterThan(0);
    expect(inert).toMatchObject({ scripts: 0, images: 0, handlers: 0, jsLinks: 0, pwned: null });
    expect(inert.text).toContain("Reports need an export format.");
    // A remote image is shown as text with its URL, never requested.
    expect(inert.text).toContain("http://127.0.0.1:9/x.png");
  });

  it("mouse path: every question type, the confirmation, Answered at once, no second submit, the Activity line (AC-M7-06, -10)", async () => {
    // Single choice with Other and a comment.
    await question("format").$("[aria-label='Other: write your own answer']").click();
    await question("format").$(".decision-q__other input").setValue("TOML");
    await question("format").$("button=+ Add a comment").click();
    await question("format").$(".decision-q__comment-field textarea").setValue("Easy to diff.");
    // Multiple within min/max: the third is refused once two are chosen.
    await question("targets").$("[role='checkbox'][aria-label='Local disk']").click();
    await question("targets").$("[role='checkbox'][aria-label='E-mail draft']").click();
    await expect(
      question("targets").$("[role='checkbox'][aria-label='Clipboard']"),
    ).toHaveAttribute("aria-disabled", "true");
    await question("compress").$("[role='radio'][aria-label='Yes']").click();
    await question("naming").$(".decision-q__textbox input").setValue("report-{date}.toml");
    await question("notes").$(".decision-q__textbox textarea").setValue("Keep the header row.");
    const review = doc().$("button=Review answer…");
    await expect(review).toBeEnabled();
    await review.click();
    const dialog = $("[role='alertdialog'].decision-confirm");
    await dialog.waitForDisplayed({ timeout: 5_000 });
    await expect(dialog).toHaveText(expect.stringContaining("Save your answer?"));
    await expect(dialog).toHaveText(expect.stringContaining("TOML"));
    await expect(dialog).toHaveText(expect.stringContaining("report-{date}.toml"));
    // Nothing written before Save answer.
    expect(existsSync(join(DIR, `${ids.mouse}.answer.yaml`))).toBe(false);
    await shot("confirmation");
    await dialog.$("button=Save answer").click();
    await expect(pill()).toHaveText(expect.stringContaining("Answered"), { wait: 5_000 });
    await expect(doc().$("button=Review answer…")).not.toExist();
    const answer = readFileSync(join(DIR, `${ids.mouse}.answer.yaml`), "utf8");
    expect(answer).toContain("other_text: TOML");
    expect(answer).toContain("comment: Easy to diff.");
    expect(answer).toMatch(/option_ids: \[disk, email\]|- disk\n\s+- email/);
    expect(answer).toContain("report-{date}.toml");
    expect(answer).toContain("Keep the header row.");
    // The widget has none waiting; the badge is gone (AC-M7-02).
    await expect($("[data-testid='decision-badge']")).not.toExist({ wait: 5_000 });
    // One Activity line, which opens the decision.
    await showLeftTab(B, "Activity");
    const activity = $(`${B} section.widget[aria-labelledby$='-activity-title']`);
    await expect(activity).toHaveText(expect.stringContaining(`Decision answered: ${ids.mouse}`), {
      wait: 10_000,
    });
  });

  it("a correction: Correct answer…, a reason, the warning confirmation; History shows two versions, active first, both answered in Kodare (AC-M7-03, -06)", async () => {
    await openFromWidget(ids.mouse);
    await doc().$("button=Correct answer…").click();
    await expect(doc().$(".decision-form__mode")).toHaveText(
      expect.stringContaining("Correcting your answer — version 2"),
    );
    await question("compress").$("[role='radio'][aria-label='No']").click();
    await doc().$(".decision-form__note textarea").setValue("Small files after all.");
    await doc().$("button=Review correction…").click();
    const dialog = $("[role='alertdialog'].decision-confirm");
    await dialog.waitForDisplayed({ timeout: 5_000 });
    await expect(dialog).toHaveText(expect.stringContaining("Save the corrected answer?"));
    // The safe answer has the focus for a correction (D-163).
    expect(await browser.execute(() => document.activeElement?.textContent)).toBe("Cancel");
    await shot("correction-confirmation");
    await dialog.$("button=Save answer").click();
    await expect(pill()).toHaveText(expect.stringContaining("version 2"), { wait: 5_000 });
    expect(readFileSync(join(DIR, `${ids.mouse}.answer.2.yaml`), "utf8")).toContain(
      "Small files after all.",
    );
    const versions = doc().$("ol[aria-label='Answer versions']");
    await expect(versions.$$("li.decision-ver")).toBeElementsArrayOfSize(2, { wait: 5_000 });
    const heads = await versions.$$(".decision-ver__n").map((e) => e.getText());
    expect(heads).toEqual(["Version 2", "Version 1"]);
    const prov = await versions.$$(".decision-prov__label").map((e) => e.getText());
    expect(prov).toEqual(["Answered in Kodare", "Answered in Kodare"]);
    await shot("corrected");
  });

  it("kodare-decision wait returns the active answer of a decision answered in Kodare at once (T-DEC-07, D-295)", async () => {
    const res = cli(["wait", ids.mouse!, "--timeout", "10"]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain(`version 2 (${ids.mouse}.answer.2.yaml): active`);
    expect(res.stdout).toContain("answered in Kodare");
    expect(res.stderr).not.toContain("waiting for");
  });

  it("keyboard only: list, arrows, 1–9, Space, Enter, Tab, Ctrl+Enter, Esc — no pointer event, a visible focus ring (AC-M7-09)", async () => {
    ids.keyboard = create("keyboard", KEYBOARD);
    await showWorkspace();
    await row(ids.keyboard).waitForExist({ timeout: 5_000 });
    await dismiss(ids.keyboard);
    // The Workspace tab's badge (the Decisions tab carries the same one, TASK-000052).
    await expect(
      $(
        `${B} [id^='left-tab-'][id$='-workspace'] [data-testid='decision-badge'][aria-label$='1 blocking']`,
      ),
    ).toExist();
    // From here on: keys only. Pointer events would be counted.
    await browser.execute(() => {
      const w = window as unknown as { pointerEvents: number };
      w.pointerEvents = 0;
      for (const t of ["pointerdown", "mousedown", "click"])
        document.addEventListener(
          t,
          (e) => {
            if ((e as MouseEvent).detail > 0 || t !== "click") w.pointerEvents++;
          },
          true,
        );
    });
    await browser.execute((el) => (el as unknown as HTMLElement).focus(), await row(ids.keyboard));
    await browser.keys("Enter");
    await expect(tab(ids.keyboard)).toHaveAttribute("aria-selected", "true", { wait: 10_000 });
    // The focus is in the first question, on its first option.
    const focused = () =>
      browser.execute(() => {
        const a = document.activeElement as HTMLElement | null;
        return {
          label: a?.getAttribute("aria-label") ?? a?.textContent ?? "",
          question: a?.closest("section[data-question]")?.getAttribute("data-question") ?? null,
          tag: a?.tagName ?? "",
        };
      });
    await browser.waitUntil(async () => (await focused()).question === "colour", {
      timeout: 5_000,
      timeoutMsg: "the focus did not go to the first question",
    });
    // A visible focus ring on the focused option.
    const ring = await browser.execute(() => {
      const s = getComputedStyle(document.activeElement!);
      return { outline: s.outlineStyle, width: s.outlineWidth, shadow: s.boxShadow };
    });
    expect(ring.outline !== "none" && ring.width !== "0px" ? true : ring.shadow !== "none").toBe(
      true,
    );
    await shot("keyboard-focus");
    // Down to Blue, Enter: chosen, on to the next question.
    await browser.keys("ArrowDown");
    expect((await focused()).label).toBe("Blue");
    await browser.keys("Enter");
    await browser.waitUntil(async () => (await focused()).question === "extras");
    // Space toggles a checkbox; 3 picks the third; Enter goes on.
    await browser.keys(" ");
    await browser.keys("3");
    await browser.keys("Enter");
    await browser.waitUntil(async () => (await focused()).question === "dark");
    // 1 picks Yes and goes on.
    await browser.keys("1");
    await browser.waitUntil(async () => (await focused()).question === "name");
    await browser.keys("Report theme");
    // Shift+Tab to the comment button of the question before, Tab back to the field.
    await browser.keys(["Shift", "Tab"]);
    expect((await focused()).question).toBe("dark");
    await browser.keys(["Tab"]);
    expect(await focused()).toMatchObject({ question: "name", tag: "INPUT" });
    // Ctrl+Enter: the confirmation; Esc: back with the input kept; again; Enter saves (Save answer is focused).
    await browser.keys(["Control", "Enter"]);
    const dialog = $("[role='alertdialog'].decision-confirm");
    await dialog.waitForDisplayed({ timeout: 5_000 });
    await browser.keys("Escape");
    await dialog.waitForDisplayed({ reverse: true, timeout: 5_000 });
    expect(await question("name").$("input").getValue()).toBe("Report theme");
    await browser.keys(["Control", "Enter"]);
    await dialog.waitForDisplayed({ timeout: 5_000 });
    await expect(dialog).toHaveText(expect.stringContaining("Blue"));
    await expect(dialog).toHaveText(expect.stringContaining("Grid lines"));
    await expect(dialog).toHaveText(expect.stringContaining("Totals row"));
    await browser.keys("Enter");
    await expect(pill()).toHaveText(expect.stringContaining("Answered"), { wait: 5_000 });
    const answer = readFileSync(join(DIR, `${ids.keyboard}.answer.yaml`), "utf8");
    expect(answer).toContain("blue");
    expect(answer).toMatch(/grid[\s\S]*totals/);
    expect(answer).toContain("Report theme");
    // Esc from the decision: back to the widget's list.
    await browser.keys("Escape");
    await browser.waitUntil(
      () =>
        browser.execute(
          () => document.activeElement?.getAttribute("data-decision-row") ?? null,
        ) as Promise<string | null>,
      { timeout: 5_000, timeoutMsg: "Esc did not return to the widget's list" },
    );
    expect(
      await browser.execute(() => (window as unknown as { pointerEvents: number }).pointerEvents),
    ).toBe(0);
  });

  it("an answer file written outside Kodare shows as External; one written while the form is open is refused and left as it is (AC-M7-06)", async () => {
    ids.external = create("external", simple("Answered elsewhere"));
    await row(ids.external).waitForExist({ timeout: 5_000 });
    await dismiss(ids.external);
    const decisionFile = join(DIR, `${ids.external}.decision.yaml`);
    writeFileSync(
      join(DIR, `${ids.external}.answer.yaml`),
      externalAnswer(ids.external, decisionFile),
    );
    await openFromWidget(ids.external);
    await expect(pill()).toHaveText(expect.stringContaining("Answered"), { wait: 5_000 });
    await expect(doc().$(".decision-prov__label")).toHaveText(
      "External — no Kodare record on this machine",
    );

    ids.race = create("race", simple("Answered while you were answering"));
    await row(ids.race).waitForExist({ timeout: 5_000 });
    await dismiss(ids.race);
    await openFromWidget(ids.race);
    await question("pick").$("[role='radio'][aria-label^='One']").click();
    const raceFile = join(DIR, `${ids.race}.answer.yaml`);
    const written = externalAnswer(ids.race, join(DIR, `${ids.race}.decision.yaml`));
    writeFileSync(raceFile, written);
    await doc().$("button=Review answer…").click();
    const confirm = $("[role='alertdialog'].decision-confirm");
    await confirm.waitForDisplayed({ timeout: 5_000 });
    await confirm.$("button=Save answer").click();
    await expect($("[role='alertdialog']")).toHaveText(
      expect.stringContaining("This decision was answered meanwhile"),
      { wait: 5_000 },
    );
    await shot("answered-meanwhile");
    expect(readFileSync(raceFile, "utf8")).toBe(written);
    expect(existsSync(join(DIR, `${ids.race}.answer.2.yaml`))).toBe(false);
    await $("[role='alertdialog']").$("button=Close").click();
  });

  it("protocol files are read-only in the editor (T-M6-08)", async () => {
    await $(B).$("button=Files").click();
    const tree = `${B} [role='tree'][aria-label='Files']`;
    await $(`${tree} [data-path='workspace']`).click();
    await $(`${tree} [data-path='workspace/decisions']`).click();
    const file = `workspace/decisions/${ids.mouse}.decision.yaml`;
    await $(`${tree} [data-path='${file}']`).click();
    await expect($(`${B} .documents__notice[role='note']`)).toHaveText(
      expect.stringContaining("Read-only: decision files are written only by Claude Code"),
      { wait: 10_000 },
    );
    // Shown as its tree; Edit is not offered.
    await expect($(`${B} .documents__modes`).$("button=Edit")).toBeDisabled();
    await shot("protocol-file");
  });

  it("a decision tab is restored after a restart and follows the watcher: withdrawn, superseded (AC-M7-08, -03)", async () => {
    ids.withdraw = create("withdraw", simple("Dropped later"));
    ids.old = create("old", simple("Replaced later"));
    await showWorkspace();
    for (const id of [ids.withdraw, ids.old]) {
      await row(id).waitForExist({ timeout: 5_000 });
      await dismiss(id);
    }
    await openFromWidget(ids.old);
    await openFromWidget(ids.withdraw);
    // Saved with the project's tabs, then a restart restores them.
    const tabs = () =>
      JSON.stringify(
        (
          JSON.parse(readFileSync(join(BETA, ".kodare/project.json"), "utf8")) as {
            documents: unknown;
          }
        ).documents,
      );
    await browser.waitUntil(() => tabs().includes(`decision:${ids.withdraw}`), {
      timeout: 10_000,
      timeoutMsg: "the decision tab was not saved",
    });
    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [] },
    } as WebdriverIO.Capabilities);
    await $("#app-root").waitForExist({ timeout: 10_000 });
    await $(`.tab__label[title='${BETA}']`).click();
    await expect(tab(ids.withdraw)).toExist({ wait: 10_000 });
    await expect(tab(ids.old)).toExist();
    await tab(ids.withdraw).click();
    await expect(pill()).toHaveText(expect.stringContaining("Waiting"), { wait: 10_000 });
    // Claude withdraws it: the open tab follows.
    const withdrawn = cli(["withdraw", ids.withdraw, "--reason", "Not needed any more"]);
    expect(withdrawn.status).toBe(0);
    await expect(doc()).toHaveText(expect.stringContaining("Withdrawn by Claude"), {
      wait: 5_000,
    });
    await expect(doc()).toHaveText(expect.stringContaining("Not needed any more"));
    await shot("withdrawn");
    // A newer decision supersedes the other.
    ids.newer = create("newer", simple("Replacement"));
    const superseded = cli(["supersede", ids.old, "--by", ids.newer]);
    expect(superseded.status).toBe(0);
    await tab(ids.old).click();
    await expect(doc()).toHaveText(
      expect.stringContaining("Superseded — replaced by a newer decision"),
      { wait: 5_000 },
    );
    await expect(doc()).toHaveText(expect.stringContaining(ids.newer));
    await dismiss(ids.newer);
  });

  it("a fake auto level outside Kodare never makes Kodare answer (F-M6-08, TASK-000057)", async () => {
    // Kodare's own level is still off here: the CLI refuses and names Settings.
    ids.fake = create("fake", simple("Faked auto level"));
    mkdirSync(DRAFTS, { recursive: true });
    writeFileSync(join(DRAFTS, "proposal.yaml"), PROPOSAL);
    const refused = cli(["answer", ids.fake, join(DRAFTS, "proposal.yaml")]);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("Settings");
    // A level file of the CLI's own making (another config folder) may let it write a proposal…
    const fake = join(E2E_TMP, "fake-config");
    mkdirSync(join(fake, "kodare"), { recursive: true });
    const { projectId } = JSON.parse(readFileSync(join(BETA, ".kodare/project.json"), "utf8")) as {
      projectId: string;
    };
    writeFileSync(
      join(fake, "kodare/decisions-auto.json"),
      JSON.stringify({
        version: 1,
        projects: [{ projectId, root: BETA, level: "all_except_locked", countdownSeconds: 1 }],
      }),
    );
    const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: fake, KODARE_AIWS: AIWS };
    delete env.DBUS_SESSION_BUS_ADDRESS;
    spawnSync(E2E_DECISION_CLI, ["answer", ids.fake, join(DRAFTS, "proposal.yaml")], {
      cwd: BETA,
      env,
      encoding: "utf8",
    });
    // …but Kodare, whose own level is off, never commits it.
    await browser.pause(4_000);
    expect(existsSync(join(DIR, `${ids.fake}.answer.yaml`))).toBe(false);
    await dismiss(ids.fake);
    // Withdrawn, so the later tests' counts of waiting decisions stay as they were.
    expect(cli(["withdraw", ids.fake, "--reason", "test done"]).status).toBe(0);
  });

  it("a long (≈ 30 KiB) code preview scrolls in its box, the page stays responsive and arrows still move (TASK-000057)", async () => {
    const code = Array.from(
      { length: 600 },
      (_, i) => `            const line_${String(i).padStart(4, "0")} = "${"x".repeat(24)}";`,
    ).join("\n");
    ids.long = create(
      "long",
      `${HEADER}title: A long preview
priority: normal
blocking: []
context:
  description: One option shows a long code preview.
  why_human_input: Yours to decide.
  impact: Little.
questions:
  - id: pick
    header: Pick
    prompt: Which one?
    type: single
    options:
      - id: one
        label: One
        preview:
          kind: code
          language: javascript
          content: |
${code}
      - { id: two, label: Two }
`,
    );
    await dismiss(ids.long);
    await openFromWidget(ids.long);
    const preview = doc().$(".decision-q__preview");
    await preview.waitForDisplayed({ timeout: 10_000 });
    // Responsive: a round trip to the page is quick right after the preview drew.
    const start = Date.now();
    await browser.execute(() => performance.now());
    expect(Date.now() - start).toBeLessThan(1_000);
    // The preview scrolls inside its box; the decision document does not grow by the whole code.
    const sizes = await browser.execute(() => {
      const box = document.querySelector<HTMLElement>(".decision-q__preview")!;
      const scroller = [box, ...box.querySelectorAll<HTMLElement>("*")].find(
        (e) => e.scrollHeight > e.clientHeight + 10 && getComputedStyle(e).overflowY !== "visible",
      );
      return { scrolls: scroller !== undefined, height: box.getBoundingClientRect().height };
    });
    expect(sizes.scrolls).toBe(true);
    expect(sizes.height).toBeLessThan(2_000);
    // The keyboard still moves between the options.
    const options = doc().$$("section[data-question='pick'] .decision-opt");
    await browser.execute((el) => (el as unknown as HTMLElement).focus(), await options[0]!);
    await browser.keys("ArrowDown");
    await browser.waitUntil(
      () =>
        browser.execute(() => document.activeElement?.closest(".decision-opt")?.textContent ?? ""),
      { timeout: 3_000 },
    );
    expect(
      await browser.execute(
        () => document.activeElement?.closest(".decision-opt")?.textContent ?? "",
      ),
    ).toContain("Two");
    expect(cli(["withdraw", ids.long, "--reason", "test done"]).status).toBe(0);
  });

  it("auto mode: a proposal counts down in the decision, the widget and a notice; Pause stops it for good (AC-M7-13)", async () => {
    // The level is set in Settings › Project; the countdown is the default 10 s (changed by hand, DEC-000051).
    await $(B).$("[role='tablist'][aria-label='Right panel']").$("button=Settings").click();
    const auto = $(`${B} [aria-label='Decision auto mode']`);
    await auto.waitForDisplayed({ timeout: 10_000 });
    await expect(auto.$("input[aria-label='Countdown (seconds)']")).not.toExist();
    // Below Kodare in this project, Trust and Files and search (TASK-000112): brought into the middle of the view.
    await auto.$("select").scrollIntoView({ block: "center" });
    await auto.$("select").selectByVisibleText("Normal");
    await expectSaved();
    expect(cli(["list"]).stdout).toContain("auto: normal");

    ids.paused = create(
      "paused",
      simple("Paused by you", "\n  files:\n    - path: README.md\n      line: 3"),
    );
    await showWorkspace();
    await row(ids.paused).waitForExist({ timeout: 5_000 });
    // Opened before Claude proposes (nothing to pause yet).
    await openFromWidget(ids.paused);
    mkdirSync(DRAFTS, { recursive: true });
    writeFileSync(join(DRAFTS, "proposal.yaml"), PROPOSAL);
    const proposed = cli(["answer", ids.paused, join(DRAFTS, "proposal.yaml")]);
    expect(proposed.status).toBe(0);
    const banner = doc().$(".decision__banner--auto");
    await expect(banner).toHaveText(expect.stringContaining("Claude Code will answer"), {
      wait: 5_000,
    });
    await expect(notice(ids.paused).$(".notice__auto--running")).toExist({ wait: 5_000 });
    await shot("proposal-countdown");
    await banner.$("button=Pause").click();
    await expect(doc()).toHaveText(
      expect.stringContaining("Paused — Claude Code will not answer this decision"),
      { wait: 5_000 },
    );
    await expect(notice(ids.paused)).toHaveText(expect.stringContaining("Paused"), {
      wait: 5_000,
    });
    await shot("proposal-paused");
    // Longer than the countdown: never committed.
    await browser.pause(12_000);
    expect(existsSync(join(DIR, `${ids.paused}.answer.yaml`))).toBe(false);
    await expect(pill()).toHaveText(expect.stringContaining("Waiting"));
    await dismiss(ids.paused);
  });

  it("auto mode: left alone, a 3 s countdown commits Claude's proposal; History says so (AC-M7-13)", async () => {
    // The countdown changed by hand in Kodare's config (DEC-000051: no row in Settings); the next level change in
    // Settings reads it and keeps it.
    const autoFile = join(E2E_TMP, "config/kodare/decisions-auto.json");
    const stored = JSON.parse(readFileSync(autoFile, "utf8")) as {
      projects: { countdownSeconds: number }[];
    };
    expect(stored.projects).toHaveLength(1);
    stored.projects[0]!.countdownSeconds = 3;
    writeFileSync(autoFile, JSON.stringify(stored));
    await $(B).$("[role='tablist'][aria-label='Right panel']").$("button=Settings").click();
    const auto = $(`${B} [aria-label='Decision auto mode']`);
    await auto.waitForDisplayed({ timeout: 10_000 });
    await auto.$("select").scrollIntoView({ block: "center" });
    await auto.$("select").selectByVisibleText("All except locked");
    await expectSaved();
    expect(
      (JSON.parse(readFileSync(autoFile, "utf8")) as typeof stored).projects[0]!.countdownSeconds,
    ).toBe(3);
    ids.auto = create("auto", simple("Left to Claude"));
    const proposed = cli(["answer", ids.auto, join(DRAFTS, "proposal.yaml")]);
    expect(proposed.status).toBe(0);
    await browser.waitUntil(() => existsSync(join(DIR, `${ids.auto}.answer.yaml`)), {
      timeout: 15_000,
      timeoutMsg: "the proposal was not committed after its countdown",
    });
    const answer = readFileSync(join(DIR, `${ids.auto}.answer.yaml`), "utf8");
    expect(answer).toContain("answered_by: claude_auto");
    await openFromWidget(ids.auto);
    await expect(doc().$(".decision-prov__label")).toHaveText(
      "Answered automatically by Claude Code",
      { wait: 5_000 },
    );
    await shot("answered-automatically");
  });

  it("the Inbox window: opened from the widget on beta, a proposal shown, follows the project tab, only open projects (AC-M7-11, -12)", async () => {
    ids.inbox = create("inbox", simple("Answered in the Inbox window"));
    await showWorkspace();
    await row(ids.inbox).waitForExist({ timeout: 5_000 });
    await dismiss(ids.inbox);
    const main = await browser.getWindowHandle();
    await widget().$("button=Open Inbox window").click();
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 2, {
      timeout: 10_000,
      timeoutMsg: "the Inbox window did not open",
    });
    const inboxHandle = (await browser.getWindowHandles()).find((h) => h !== main)!;
    await browser.switchToWindow(inboxHandle);
    // The title says Kodare, not the project folder (TASK-000053).
    await browser.waitUntil(async () => (await browser.getTitle()) === "Decisions — Kodare", {
      timeout: 5_000,
      timeoutMsg: 'the Inbox window\'s title is not "Decisions — Kodare"',
    });
    await $(".inbox").waitForExist({ timeout: 10_000 });
    const select = $(".inbox__select");
    await expect(select).toHaveText(expect.stringContaining("beta"), { wait: 5_000 });
    // Only the open projects (gamma is not open).
    const options = await select.$$("option").map((o) => o.getText());
    expect(options).toHaveLength(2);
    expect(options.join("\n")).toContain("alpha");
    expect(options.join("\n")).not.toContain("gamma");
    // The first waiting decision (oldest first) is shown by itself; then the one with the paused proposal.
    await expect($(".inbox__detail .decision__id")).toHaveText(ids.newer!, { wait: 5_000 });
    await inboxRow(ids.paused!).click();
    await expect($(".inbox__detail .decision__id")).toHaveText(ids.paused!, { wait: 5_000 });
    await expect($(".inbox__detail")).toHaveText(expect.stringContaining("Paused"));
    await shot("inbox-proposal");

    // The main window's tab switch: the Inbox window follows.
    await browser.switchToWindow(main);
    await $(`.tab__label[title='${ALPHA}']`).click();
    await browser.switchToWindow(inboxHandle);
    await expect($(".inbox__body")).toHaveText(expect.stringContaining("alpha"), {
      wait: 5_000,
    });
    await browser.switchToWindow(main);
    await $(`.tab__label[title='${BETA}']`).click();
    await browser.switchToWindow(inboxHandle);
    await expect($(".inbox__detail .decision__id")).toExist({ wait: 5_000 });

    // Narrow: the list, then one decision with the way back (Esc too).
    const wide = await browser.getWindowSize();
    await browser.setWindowSize(560, 700);
    await $(".inbox__panes--narrow").waitForExist({ timeout: 5_000 });
    await expect($(".inbox__detail")).not.toExist();
    await shot("inbox-narrow-list");
    await inboxRow(ids.inbox!).click();
    await expect($(".inbox__detail .decision__id")).toHaveText(ids.inbox!, { wait: 5_000 });
    await expect($(".inbox__back").$("button=← All decisions")).toExist();
    await shot("inbox-narrow-decision");
    await browser.keys("Escape");
    await expect($(".inbox__list")).toExist({ wait: 5_000 });
    await expect($(".inbox__detail")).not.toExist();
    await browser.setWindowSize(wide.width, wide.height);
    await $(".inbox__panes--narrow").waitForExist({ reverse: true, timeout: 5_000 });
    ids.inboxHandle = inboxHandle;
    ids.main = main;
  });

  it("the Inbox window: an answer there updates the main window's badge; a file link opens in the main window's Documents", async () => {
    await inboxRow(ids.inbox!).click();
    await expect($(".inbox__detail .decision__id")).toHaveText(ids.inbox, { wait: 5_000 });
    await $(
      ".inbox__detail section[data-question='pick'] [role='radio'][aria-label^='Two']",
    ).click();
    await $(".inbox__detail").$("button=Review answer…").click();
    const dialog = $("[role='alertdialog'].decision-confirm");
    await dialog.waitForDisplayed({ timeout: 5_000 });
    await shot("inbox-confirmation");
    await dialog.$("button=Save answer").click();
    // T-INV-48 (WB-25): saved, the window moves on to the next waiting decision and says so.
    await expect($(".inbox__notice--info")).toHaveText(
      expect.stringContaining(`Answer to ${ids.inbox} saved.`),
      { wait: 5_000 },
    );
    await expect($(".inbox__detail .decision__id")).not.toHaveText(ids.inbox!, { wait: 5_000 });
    expect(existsSync(join(DIR, `${ids.inbox}.answer.yaml`))).toBe(true);
    await browser.switchToWindow(ids.main!);
    // Three were waiting; two left (the replacement and the paused proposal).
    await expect(
      $(`${B} [id^='left-tab-'][id$='-workspace'] [data-testid='decision-badge']`),
    ).toHaveAttribute("aria-label", "2 decisions waiting for you", { wait: 5_000 });
    // The file link of the paused decision, from the Inbox window.
    await browser.switchToWindow(ids.inboxHandle!);
    await inboxRow(ids.paused!).click();
    await $(".inbox__detail").$("button=README.md:3").click();
    await browser.switchToWindow(ids.main!);
    await expect($(`${B} [role='tab'][data-doc-id='README.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
      { wait: 5_000 },
    );
  });

  it("the Inbox window: an unsent answer is named in the main window's close question, and closing the window asks first (D-188)", async () => {
    await browser.switchToWindow(ids.inboxHandle!);
    await inboxRow(ids.paused!).click();
    await $(
      ".inbox__detail section[data-question='pick'] [role='radio'][aria-label^='Two']",
    ).click();
    await browser.switchToWindow(ids.main!);
    await $("button[aria-label='Close beta']").click();
    const q = $("[role='alertdialog']");
    await expect(q).toHaveText(
      expect.stringContaining(
        `Answer to ${ids.paused} — Paused by you (not saved, Decision Inbox window)`,
      ),
      { wait: 5_000 },
    );
    await shot("close-question-unsent");
    await q.$("button=Cancel").click();
    await q.waitForExist({ reverse: true, timeout: 5_000 });
    await expect($(`.tab__label[title='${BETA}']`)).toExist();

    await browser.switchToWindow(ids.inboxHandle!);
    await browser.keys(["Control", "w"]);
    const ask = $("[role='alertdialog'].inbox__close-question");
    await expect(ask).toHaveText(expect.stringContaining(`Answer to ${ids.paused}`), {
      wait: 5_000,
    });
    await shot("inbox-close-question");
    await ask.$("button=Keep editing").click();
    await ask.waitForExist({ reverse: true, timeout: 5_000 });
    expect(await browser.getWindowHandles()).toHaveLength(2);
    await browser.keys(["Control", "w"]);
    await ask.$("button=Discard and close").click();
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, {
      timeout: 10_000,
      timeoutMsg: "the Inbox window did not close",
    });
    await browser.switchToWindow(ids.main!);
    // Nothing of it was written.
    expect(existsSync(join(DIR, `${ids.paused}.answer.yaml`))).toBe(false);
    expect(readdirSync(DIR).filter((f) => f.startsWith(ids.paused!))).not.toContain(
      `${ids.paused}.answer.yaml`,
    );
  });
});
