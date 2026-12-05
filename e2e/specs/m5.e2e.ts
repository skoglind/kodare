// M5 end-to-end coverage (skeleton, T-M5-06; T-M5-07/08 add the Explorer node and the Settings section; T-M5-09
// completes it): an AI workspace outside the project. Beta is trusted (D-135), then its own settings file names a
// folder next to the projects: the settings reload re-resolves the AI workspace, and Kodare keeps beta's worklog there
// (REQ-AIW-04, REQ-WLOG-02), with the owner record and the lock of the open project (H9). Alpha, also trusted and
// pointed at the same folder, writes nothing there; Settings names beta to it. The Explorer shows the folder as its own
// node (AC-M5-11 E); a missing one is created only by Create (AC-M5-04 E); a path change shows both locations
// (AC-M5-05 E).
//
// The app starts with alpha and beta (wdio.conf.ts), on a fresh temporary folder per spec. Not run yet at the time
// of writing (screen locked): first run with T-M5-09.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { E2E_APPLICATION, E2E_PROJECTS, E2E_TMP } from "../paths";
import { clickElement } from "../helpers";

const [ALPHA, BETA] = [E2E_PROJECTS[0]!, E2E_PROJECTS[1]!];
/** The shared folder outside both projects. */
const AI = join(E2E_TMP, "ai-outside");
/** Alpha's own AI workspace later: missing until Create. */
const AI2 = join(E2E_TMP, "ai-alpha");
const A = "[aria-label='alpha']";
const B = "[aria-label='beta']";

/** Shows project `name` (its tab). */
async function show(name: "alpha" | "beta"): Promise<void> {
  await $(`.tab__label[title='${name === "alpha" ? ALPHA : BETA}']`).click();
}

/**
 * The AI workspace step of Settings › This project › Kodare in this project in project region `P` (opened from the
 * right panel), its details open (a ready AI workspace is folded to one line, TASK-000111).
 */
async function aiwsSection(P: string) {
  const rightTabs = $(`${P} [role='tablist'][aria-label='Right panel']`);
  await rightTabs.$("button=Settings").click();
  const section = $(`${P} .settings section[aria-labelledby='settings-ai-workspace']`);
  await section.waitForDisplayed({ timeout: 10_000 });
  const details = section.$(".settings__step-head > button[aria-expanded='false']");
  if (await details.isExisting()) await details.click();
  return section;
}

/** The AI workspace node of the Files tab in project region `P`. */
async function aiwsNode(P: string) {
  await $(P).$("button=Files").click();
  const node = $(`${P} section.aiws-node:not(.worktrees-node)`);
  await node.waitForDisplayed({ timeout: 10_000 });
  return node;
}

/** Trusts the project with aria-label `name` in Settings › Project (D-135). */
async function trust(name: string): Promise<void> {
  const P = `[aria-label='${name}']`;
  await $(`.tab__label[title='${name === "alpha" ? ALPHA : BETA}']`).click();
  const rightTabs = $(`${P} [role='tablist'][aria-label='Right panel']`);
  const section = $(`${P} .settings section[aria-labelledby='settings-project-trust']`);
  await rightTabs.$("button=Settings").click();
  await section.waitForDisplayed({ timeout: 10_000 });
  await clickElement(section.$("button=Trust this project"));
  await expect(section.$("[role='status']")).toHaveText(expect.stringContaining("Trusted at"), {
    wait: 10_000,
  });
  await rightTabs.$("button=Documents").click();
}

/** Points the project at `root` to the outside AI workspace through its own settings file. */
function pointAt(root: string): void {
  writeFileSync(
    join(root, ".kodare/settings.json"),
    JSON.stringify({ aiWorkspace: { directory: AI } }, null, 2),
  );
}

const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

describe("M5 AI workspace outside the project", () => {
  before(() => {
    mkdirSync(AI, { recursive: true });
  });

  it("keeps a trusted project's worklog in its outside AI workspace, with its owner record and lock (T-M5-06)", async () => {
    await trust("beta");
    pointAt(BETA);
    await browser.waitUntil(() => existsSync(join(AI, "worklog/worklog.md")), {
      timeout: 15_000,
      timeoutMsg: "no worklog in the outside AI workspace",
    });
    expect(existsSync(join(AI, "worklog/README.md"))).toBe(true);
    expect(read(join(AI, ".kodare/owner.json")).projectRoot).toBe(BETA);
    expect(read(join(AI, ".kodare/lock")).projectRoot).toBe(BETA);
    // Nothing of it in the project.
    expect(existsSync(join(BETA, "worklog"))).toBe(false);
  });

  it("another project pointed at the same folder writes nothing there (H9)", async () => {
    const owner = readFileSync(join(AI, ".kodare/owner.json"), "utf8");
    const log = readFileSync(join(AI, "worklog/worklog.md"), "utf8");
    await trust("alpha");
    pointAt(ALPHA);
    // Give the settings reload time to run; then the record and the worklog are still beta's.
    await browser.pause(3_000);
    expect(readFileSync(join(AI, ".kodare/owner.json"), "utf8")).toBe(owner);
    expect(readFileSync(join(AI, "worklog/worklog.md"), "utf8")).toBe(log);
    expect(read(join(AI, ".kodare/lock")).projectRoot).toBe(BETA);
  });

  it("the Explorer shows the outside AI workspace as its own node; a file there opens, is edited and saved (AC-M5-11 E)", async () => {
    await show("beta");
    const node = await aiwsNode(B);
    await expect(node.$("button.aiws-node__toggle")).toHaveAttribute("title", AI);
    // textContent: WebKit's WebDriver returns no visible text for a span inside a <button>, though it is shown.
    expect(await node.$(".aiws-node__name").getProperty("textContent")).toBe("ai-outside");
    const tree = `${B} [role='tree'][aria-label='AI workspace files']`;
    const row = (path: string) => $(`${tree} [data-path='${path}']`);
    // Its files, not the project's: the project tree has no worklog folder.
    await row("worklog").waitForExist({ timeout: 10_000 });
    await expect($(`${B} [role='tree'][aria-label='Files'] [data-path='worklog']`)).not.toExist();
    await row("worklog").click();
    await row("worklog/worklog.md").waitForExist({ timeout: 5_000 });
    await row("worklog/worklog.md").click();
    // An AI-workspace document: its DOM id cannot collide with a project file (T-M5-07).
    await expect($(`${B} [role='tab'][data-doc-id='/aiws/worklog/worklog.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
      { wait: 5_000 },
    );
    await $(`${B} .documents__modes`).$("button=Edit").click();
    const text = $(`${B} .cm-content[aria-label='Contents of worklog.md']`);
    await text.click();
    await browser.keys(["Control", "End"]);
    for (const ch of "\nE2E aiws line") await browser.keys([ch === "\n" ? "Enter" : ch]);
    await browser.keys(["Control", "s"]);
    await browser.waitUntil(
      () => readFileSync(join(AI, "worklog/worklog.md"), "utf8").includes("E2E aiws line"),
      { timeout: 5_000, timeoutMsg: "Ctrl+S did not save into the AI workspace" },
    );
    // A link in the AI workspace leading out of it is shown as such (the watcher lists the folder again).
    symlinkSync(E2E_TMP, join(AI, "escape"));
    await row("escape").waitForExist({ timeout: 10_000 });
    await expect(row("escape")).toHaveAttribute(
      "aria-label",
      expect.stringContaining("link outside the AI workspace"),
    );
  });

  it("Settings › Project shows the AI workspace: beta ready and Create folders; alpha names beta as owner and holder (AC-M5-12, H9)", async () => {
    await show("beta");
    const beta = await aiwsSection(B);
    await expect(beta).toHaveText(expect.stringContaining(`${AI} (outside the project)`));
    await expect(beta.$("[role='status']")).toHaveText(expect.stringContaining("is ready"));
    await beta.$("button=Create folders").click();
    const report = beta.$("[role='region'][aria-label='Create folders report']");
    await report.waitForDisplayed({ timeout: 10_000 });
    await expect(report).toHaveText(expect.stringContaining("Created:"));
    expect(existsSync(join(AI, "planning/tasks"))).toBe(true);
    // The worklog beta writes into stays as it was (a seed is never rewritten).
    expect(readFileSync(join(AI, "worklog/worklog.md"), "utf8")).toContain("E2E aiws line");

    await show("alpha");
    const alpha = await aiwsSection(A);
    await expect(alpha).toHaveText(
      expect.stringContaining("Its owner record names the project beta"),
      {
        wait: 10_000,
      },
    );
    await expect(alpha).toHaveText(expect.stringContaining("In use by the project beta"));
    // Beta holds the lock: no Take ownership, only Check again (close it there first).
    await expect(alpha.$("button=Take ownership…")).not.toExist();
    await expect(alpha.$("button=Check again")).toExist();
    expect(read(join(AI, ".kodare/owner.json")).projectRoot).toBe(BETA);
  });

  it("a missing AI workspace is shown, not created; Create creates it and the worklog follows (AC-M5-04 E)", async () => {
    await show("alpha");
    writeFileSync(
      join(ALPHA, ".kodare/settings.json"),
      JSON.stringify({ aiWorkspace: { directory: AI2 } }, null, 2),
    );
    const node = await aiwsNode(A);
    await expect(node.$(".aiws-node__state")).toHaveText("Missing", { wait: 10_000 });
    await browser.pause(1_000);
    expect(existsSync(AI2)).toBe(false);
    await node.$("button=Create AI workspace…").click();
    const dialog = $("[role='alertdialog']");
    await expect(dialog).toHaveText(expect.stringContaining(AI2));
    await dialog.$("button=Create").click();
    await browser.waitUntil(() => existsSync(join(AI2, "worklog/worklog.md")), {
      timeout: 15_000,
      timeoutMsg: "Create did not bring the worklog (the status was not followed)",
    });
    expect(read(join(AI2, ".kodare/owner.json")).projectRoot).toBe(ALPHA);
    await expect(node.$(".aiws-node__state")).not.toExist();
    await $(
      `${A} [role='tree'][aria-label='AI workspace files'] [data-path='worklog']`,
    ).waitForExist({
      timeout: 10_000,
    });
  });

  it("after the path change both locations are shown until Dismiss; the old one is untouched (AC-M5-05 E)", async () => {
    const before = readdirSync(AI).sort();
    await show("alpha");
    const alpha = await aiwsSection(A);
    const changed = alpha.$("[role='group'][aria-label='Location changed']");
    await changed.waitForDisplayed({ timeout: 10_000 });
    await expect(changed).toHaveText(expect.stringContaining(`Previous location: ${AI}`));
    await expect(changed).toHaveText(expect.stringContaining("nothing was moved"));
    await expect(changed).toHaveText(expect.stringContaining(`New location: ${AI2}`));
    await changed.$("button=Dismiss").click();
    await expect(changed).not.toExist({ wait: 5_000 });
    expect(readdirSync(AI).sort()).toEqual(before);
  });

  it("the global default (by hand) and a project's folder set in Settings are what the next start resolves (AC-M5-09 E)", async () => {
    // T-M5-10 (F-M5-09, F-M5-10): aiWorkspace.defaultDirectory in the global file, written by hand (no control since
    // DEC-000051); alpha's own Folder; beta's own value emptied, so beta follows the default. Then a restart without
    // arguments (the saved session).
    /** Types `value` into the field `selector` and commits it (Enter). */
    const commit = async (selector: string, value: string) => {
      const field = $(selector);
      await field.waitForDisplayed({ timeout: 10_000 });
      await field.click();
      // WebKit's driver refuses an empty text for setValue, and clearValue fires no input event for React: select all
      // and type over the selection, so there is no empty moment a blur could save; Backspace only to empty it.
      await browser.keys(["Control", "a"]);
      if (value === "") await browser.keys(["Backspace"]);
      else await browser.keys([...value]);
      await browser.keys(["Enter"]);
    };
    /** Change folder… in project region `P` (TASK-000111): the new folder typed, then Switch. */
    const changeFolder = async (P: string, value: string) => {
      const section = await aiwsSection(P);
      await section.$("button=Change folder…").click();
      const dialog = $(`${P} [role='alertdialog']`);
      await dialog.waitForDisplayed({ timeout: 10_000 });
      await expect(dialog).toHaveText(expect.stringContaining("Nothing is moved"));
      const field = dialog.$("input[type='text']");
      await field.click();
      await browser.keys(["Control", "a"]);
      if (value === "") await browser.keys(["Backspace"]);
      else await browser.keys([...value]);
      await dialog.$("button=Switch").click();
      await expect(dialog).not.toExist({ wait: 10_000 });
    };
    const globalFile = join(E2E_TMP, "config/kodare/settings.json");
    const global = existsSync(globalFile) ? read(globalFile) : {};
    writeFileSync(
      globalFile,
      JSON.stringify({
        ...global,
        aiWorkspace: {
          ...(global.aiWorkspace as object | undefined),
          defaultDirectory: "ai-default",
        },
      }),
    );
    await show("alpha");
    await aiwsSection(A);
    await changeFolder(A, "notes/ai");
    await browser.waitUntil(
      () =>
        (read(join(ALPHA, ".kodare/settings.json")).aiWorkspace as Record<string, unknown>)
          ?.directory === "notes/ai",
      { timeout: 10_000, timeoutMsg: "alpha's folder was not written" },
    );
    await show("beta");
    await changeFolder(B, "");
    await browser.waitUntil(
      () =>
        (
          read(join(BETA, ".kodare/settings.json")).aiWorkspace as
            Record<string, unknown> | undefined
        )?.directory === undefined,
      { timeout: 10_000, timeoutMsg: "beta's folder was not removed" },
    );
    // The session (both projects open) was saved long ago; give a last save time anyway.
    await browser.pause(1_000);

    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [] },
    } as WebdriverIO.Capabilities);
    await $("#app-root").waitForExist({ timeout: 10_000 });
    await $(`.tab__label[title='${BETA}']`).waitForExist({ timeout: 10_000 });

    await show("alpha");
    const alpha = await aiwsSection(A);
    await expect(alpha).toHaveText(expect.stringContaining("notes/ai (in the project)"), {
      wait: 10_000,
    });
    await expect(alpha).toHaveText(expect.stringContaining("this project's settings: notes/ai"));
    await show("beta");
    const beta = await aiwsSection(B);
    await expect(beta).toHaveText(expect.stringContaining("ai-default (in the project)"), {
      wait: 10_000,
    });
    await expect(beta).toHaveText(expect.stringContaining("the global default: ai-default"));
    // The Global tab has no Default folder field (DEC-000051).
    await $(`${B} .settings button#settings-tab-global`).click();
    await $(`${B} .settings section[aria-labelledby='settings-appearance']`).waitForDisplayed({
      timeout: 5_000,
    });
    await expect($(`${B} .settings input[aria-label='Default folder']`)).not.toExist();
  });

  // ---- TASK-000057 (BL-13): checklist items automated ----

  it("a read-only AI workspace is shown as Read-only and nothing is written there (manual checklist M5)", async () => {
    const RO = join(E2E_TMP, "ai-readonly");
    mkdirSync(RO, { recursive: true });
    chmodSync(RO, 0o555);
    try {
      await show("alpha");
      writeFileSync(
        join(ALPHA, ".kodare/settings.json"),
        JSON.stringify({ aiWorkspace: { directory: RO } }, null, 2),
      );
      const node = await aiwsNode(A);
      await expect(node.$(".aiws-node__state")).toHaveText("Read-only", { wait: 10_000 });
      await browser.pause(1_000);
      // No worklog, no owner record, no lock: nothing at all.
      expect(readdirSync(RO)).toEqual([]);
    } finally {
      chmodSync(RO, 0o755);
    }
  });

  it("D-143: ~/.ssh is refused and nothing is written; ~/.config/ai is used with a Sensitive folder warning", async () => {
    // The app's HOME is the run's own folder (wdio.conf.ts), never the user's.
    const home = join(E2E_TMP, "home");
    const ssh = join(home, ".ssh");
    const configAi = join(home, ".config/ai");
    mkdirSync(ssh, { recursive: true });
    mkdirSync(configAi, { recursive: true });
    await show("alpha");
    writeFileSync(
      join(ALPHA, ".kodare/settings.json"),
      JSON.stringify({ aiWorkspace: { directory: ssh } }, null, 2),
    );
    const node = await aiwsNode(A);
    await expect(node.$(".aiws-node__state")).toHaveText("Refused", { wait: 10_000 });
    await browser.pause(1_000);
    expect(readdirSync(ssh)).toEqual([]);
    writeFileSync(
      join(ALPHA, ".kodare/settings.json"),
      JSON.stringify({ aiWorkspace: { directory: configAi } }, null, 2),
    );
    await expect(node.$(".aiws-node__state--caution")).toHaveText(
      expect.stringContaining("Sensitive folder"),
      { wait: 10_000 },
    );
    await expect(node.$(".aiws-node__state--caution")).toHaveAttribute(
      "title",
      expect.stringContaining("Choose another folder unless you mean it"),
    );
  });

  it("Take ownership is offered once the holder is closed and Check again is pressed; it moves the owner record (manual checklist M5)", async () => {
    // A shared folder of its own: beta (trusted) claims it, alpha then names beta as owner and holder.
    const SH = join(E2E_TMP, "ai-shared");
    mkdirSync(SH, { recursive: true });
    const point = (root: string) =>
      writeFileSync(
        join(root, ".kodare/settings.json"),
        JSON.stringify({ aiWorkspace: { directory: SH } }, null, 2),
      );
    await show("beta");
    point(BETA);
    await browser.waitUntil(() => existsSync(join(SH, ".kodare/owner.json")), {
      timeout: 15_000,
      timeoutMsg: "beta did not claim the shared folder",
    });
    expect(read(join(SH, ".kodare/owner.json")).projectRoot).toBe(BETA);
    await show("alpha");
    point(ALPHA);
    let alpha = await aiwsSection(A);
    await expect(alpha).toHaveText(expect.stringContaining("In use by the project beta"), {
      wait: 10_000,
    });
    await expect(alpha.$("button=Take ownership…")).not.toExist();
    // Close beta (the holder).
    await show("beta");
    await $(".tab--active .tab__close").click();
    await $(`.tab__label[title='${BETA}']`).waitForExist({ reverse: true, timeout: 10_000 });
    // Check again in alpha: Take ownership is offered; after the confirmation the record names alpha.
    await show("alpha");
    alpha = await aiwsSection(A);
    await alpha.$("button=Check again").click();
    await alpha.$("button=Take ownership…").waitForExist({ timeout: 10_000 });
    await alpha.$("button=Take ownership…").click();
    await $("[aria-label='Take ownership']").$("button=Take ownership").click();
    await browser.waitUntil(() => read(join(SH, ".kodare/owner.json")).projectRoot === ALPHA, {
      timeout: 10_000,
      timeoutMsg: "the owner record does not name alpha after Take ownership",
    });
  });

  it("a project moved while Kodare was closed: opened from its new place, the notice says so and the owner record follows (manual checklist M5)", async () => {
    // A relative AI workspace (inside the project; an outside one needs the moved folder trusted again, D-135):
    // alpha claims it; Kodare ends; the folder moves; Kodare opens it at the new place.
    const MOVED = `${ALPHA}-moved`;
    // It exists: a missing AI workspace is never created by itself (AC-M5-04).
    mkdirSync(join(ALPHA, "ai-rel"), { recursive: true });
    writeFileSync(
      join(ALPHA, ".kodare/settings.json"),
      JSON.stringify({ aiWorkspace: { directory: "ai-rel" } }, null, 2),
    );
    await browser.waitUntil(() => existsSync(join(ALPHA, "ai-rel/.kodare/owner.json")), {
      timeout: 15_000,
      timeoutMsg: "alpha did not claim its relative AI workspace",
    });
    await browser.deleteSession();
    renameSync(ALPHA, MOVED);
    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [MOVED] },
    } as WebdriverIO.Capabilities);
    await $("#app-root").waitForExist({ timeout: 10_000 });
    const moved = `This project moved from ${ALPHA} to ${MOVED}`;
    let seen: string[] = [];
    await browser
      .waitUntil(
        async () =>
          (seen = await $$(".notice__text").map((n) => n.getText())).some(
            (t) => t.includes(moved) && t.includes("owner record was updated"),
          ),
        { timeout: 15_000 },
      )
      .catch(() => {
        throw new Error(`no notice that the project moved; notices: ${JSON.stringify(seen)}`);
      });
    // The relative path resolves inside the new place; its owner record names the new place.
    expect(read(join(MOVED, "ai-rel/.kodare/owner.json")).projectRoot).toBe(MOVED);
  });
});
