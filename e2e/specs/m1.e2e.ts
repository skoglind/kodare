// M1 end-to-end coverage (T-M1-09): projects from the command line, tabs, layout, fullscreen, persistence across
// restarts, and the corrupt project.json notice. The first launch gets two project folders as arguments
// (`tauri:options.args` in wdio.conf.ts), which covers the first-start part of AC-M1-21; later launches choose their
// own arguments, so restoring from app.json is tested without help from the command line.
//
// The tests run in order and build on each other's state (mocha `bail` stops at the first failure, so later
// failures are never misleading). Not covered here, by design (manual checklist):
// - AC-M1-08 native directory picker: a GTK/portal dialog cannot be driven over WebDriver (D-019).
// - AC-M1-20 close flush: deleting a WebDriver session terminates the app instead of closing its window, so the
//   close handshake never runs.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChainablePromiseElement } from "webdriverio";
import { drag, LOCKED } from "../helpers";
import { E2E_APPLICATION, E2E_PROJECTS, E2E_TMP } from "../paths";

const [ALPHA, BETA, GAMMA] = E2E_PROJECTS as [string, string, string];

// WebKitWebDriver returns "" from getText() for these buttons although they are displayed; read textContent.
const text = async (el: ChainablePromiseElement | WebdriverIO.Element) =>
  String(await (await el).getProperty("textContent"));
const tabLabels = () => $$(".tab__label").map((t) => text(t));
const activeLabel = () => text($(".tab--active .tab__label"));
const exists = (sel: string) => $(sel).isExisting();
const appJson = () =>
  JSON.parse(readFileSync(join(E2E_TMP, "config/kodare/app.json"), "utf8")) as {
    projects: string[];
    active: number | null;
  };
const projectJson = (root: string) =>
  JSON.parse(readFileSync(join(root, ".kodare/project.json"), "utf8")) as {
    layout: { documentsVisible: boolean; explorerWidth: number };
    workspace?: { tab: string };
  };

async function waitForTabs(n: number) {
  await browser.waitUntil(async () => (await $$(".tab")).length === n, {
    timeout: 10_000,
    timeoutMsg: `expected ${n} project tabs`,
  });
}

/** Restarts the app with the given command-line folders (none: only the saved session is restored). */
async function restart(args: string[]) {
  await browser.reloadSession({
    "tauri:options": { application: E2E_APPLICATION, args },
  } as WebdriverIO.Capabilities);
  await $("#app-root").waitForExist({ timeout: 10_000 });
}

const B = "[aria-label='beta']";

describe("M1: projects, layout and persistence", () => {
  before(async () => {
    await $("#app-root").waitForExist({ timeout: 10_000 });
    await waitForTabs(2);
  });

  it("opens the folders given on the command line, the last one active (AC-M1-21, AC-M1-07)", async () => {
    expect(await tabLabels()).toEqual(["alpha", "beta"]);
    expect(await activeLabel()).toBe("beta");
    expect(await $(".tab--active .tab__label").getAttribute("title")).toBe(BETA);
  });

  it("creates .kodare/ with a self-ignoring .gitignore (config.json excepted) in each project (AC-M1-13, Q2)", async () => {
    for (const root of [ALPHA, BETA]) {
      expect(readFileSync(join(root, ".kodare/.gitignore"), "utf8")).toBe("*\n!config.json\n");
    }
  });

  it("switches projects by clicking a tab, each with its own layout (AC-M1-10)", async () => {
    await browser.keys(["Control", "Shift", "b"]);
    await browser.waitUntil(async () => !(await exists(`${B} .panel--explorer`)));
    await $$(".tab__label")[0]!.click();
    expect(await activeLabel()).toBe("alpha");
    expect(await $("[aria-label='alpha'] .panel--explorer").isDisplayed()).toBe(true);
    await $$(".tab__label")[1]!.click();
    expect(await exists(`${B} .panel--explorer`)).toBe(false);
    await browser.keys(["Control", "Shift", "b"]);
    await $(`${B} .panel--explorer`).waitForDisplayed();
  });

  it("hides and shows Documents with Ctrl+Shift+D (AC-M1-02)", async () => {
    await browser.keys(["Control", "Shift", "d"]);
    await browser.waitUntil(async () => !(await exists(`${B} .panel--documents`)));
    await browser.keys(["Control", "Shift", "d"]);
    await $(`${B} .panel--documents`).waitForDisplayed();
  });

  it("drags the Explorer, Documents and terminal boundaries (AC-M1-01)", async function () {
    // Pointer drags hang while the screen is locked (as in m3): run these with an unlocked session.
    if (LOCKED) this.skip();
    const explorer = await $(`${B} .panel--explorer`);
    const documents = await $(`${B} .panel--documents`);
    const upper = await $(`${B} [data-terminal-role='claude']`);
    const before = {
      explorer: (await explorer.getSize()).width,
      documents: (await documents.getSize()).width,
      upper: (await upper.getSize()).height,
    };
    await drag(`${B} [aria-label='Resize Explorer']`, 60);
    await browser.waitUntil(async () => (await explorer.getSize()).width > before.explorer + 30);
    // The Documents boundary is on the panel's left edge: dragging left widens it.
    await drag(`${B} [aria-label='Resize Documents']`, -60);
    await browser.waitUntil(async () => (await documents.getSize()).width > before.documents + 30);
    await drag(`${B} [aria-label='Resize terminals']`, 0, 60);
    await browser.waitUntil(async () => (await upper.getSize()).height > before.upper + 30);
  });

  it("collapses the Explorer when dragged below 80 px and reopens it with Ctrl+Shift+B (AC-M1-27)", async function () {
    // Pointer drags hang while the screen is locked (as in m3): run these with an unlocked session.
    if (LOCKED) this.skip();
    const panel = `${B} .panel--explorer`;
    const width = (await $(panel).getSize()).width;
    await drag(`${B} [aria-label='Resize Explorer']`, -(width - 40));
    await browser.waitUntil(async () => !(await exists(panel)));
    await browser.keys(["Control", "Shift", "b"]);
    await $(panel).waitForDisplayed();
    expect(Math.abs((await $(panel).getSize()).width - width)).toBeLessThanOrEqual(1);
  });

  it("moves a splitter from the keyboard: arrows, Shift+arrow, Enter resets (T-INV-46, UX-12)", async () => {
    const panel = `${B} .panel--explorer`;
    const splitter = `${B} [aria-label='Resize Explorer']`;
    const width = async () => (await $(panel).getSize()).width;
    // Tab reaches it; focused here directly, so the test does not depend on the tab order before it.
    await browser.execute((sel) => document.querySelector<HTMLElement>(sel)?.focus(), splitter);
    await expect($(splitter)).toBeFocused();
    await browser.keys("Enter");
    await browser.waitUntil(async () => Math.abs((await width()) - 260) <= 1, {
      timeout: 5_000,
      timeoutMsg: "Enter did not put the Explorer at its default width",
    });
    // The focus ring: the splitter is drawn in the ring's colour (no outline). Read after a key: a script's focus()
    // alone does not match :focus-visible in every WebKitGTK (CI's Ubuntu one: not after an earlier click).
    await browser.waitUntil(
      async () =>
        (await browser.execute(
          (sel) => getComputedStyle(document.querySelector(sel)!).boxShadow,
          splitter,
        )) !== "none",
      { timeout: 5_000, timeoutMsg: "the focused splitter shows no focus ring after a key" },
    );
    await browser.keys("ArrowRight");
    await browser.waitUntil(async () => Math.abs((await width()) - 276) <= 1, {
      timeout: 5_000,
      timeoutMsg: "ArrowRight did not widen the Explorer by 16 px",
    });
    await browser.keys(["Shift", "ArrowLeft"]);
    await browser.waitUntil(async () => Math.abs((await width()) - 212) <= 1, {
      timeout: 5_000,
      timeoutMsg: "Shift+ArrowLeft did not narrow the Explorer by 64 px",
    });
    await expect($(splitter)).toBeFocused();
    await browser.keys("Enter");
    await browser.waitUntil(async () => Math.abs((await width()) - 260) <= 1, { timeout: 5_000 });
  });

  it("zooms the focused terminal with Ctrl+Shift+Enter and restores the split (AC-M1-06)", async () => {
    const zoomed = async (sel: string) =>
      String(await $(sel).getAttribute("class")).includes("terminal--zoomed");
    for (const [focus, other] of [
      ["personal", "claude"],
      ["claude", "personal"],
    ] as const) {
      const f = `${B} [data-terminal-role='${focus}']`;
      const o = `${B} [data-terminal-role='${other}']`;
      await $(f).click();
      await browser.keys(["Control", "Shift", "Enter"]);
      await browser.waitUntil(() => zoomed(f));
      expect(await $(o).isDisplayed()).toBe(false);
      // The statusbar stays (AC-M9-14).
      expect(await $("footer[aria-label='Status bar']").isDisplayed()).toBe(true);
      await browser.keys(["Control", "Shift", "Enter"]);
      await $(o).waitForDisplayed();
      expect(await zoomed(f)).toBe(false);
    }
  });

  it("toggles fullscreen with F11 (AC-M1-05)", async () => {
    const isFullscreen = () =>
      browser.execute(() =>
        window.__TAURI_INTERNALS__.invoke("plugin:window|is_fullscreen", { label: "main" }),
      );
    await browser.keys("F11");
    await browser.waitUntil(async () => (await isFullscreen()) === true, { timeout: 5_000 });
    // The statusbar stays, with the time (AC-M9-14).
    await expect($("footer[aria-label='Status bar'] time")).toHaveText(/^\d\d:\d\d$/);
    await browser.keys("F11");
    await browser.waitUntil(async () => (await isFullscreen()) === false, { timeout: 5_000 });
  });

  it("writes the session to app.json (AC-M1-18)", async () => {
    await browser.waitUntil(() => existsSync(join(E2E_TMP, "config/kodare/app.json")));
    await browser.waitUntil(() => appJson().projects.length === 2 && appJson().active === 1, {
      timeout: 5_000,
    });
    expect(appJson().projects).toEqual([ALPHA, BETA]);
  });

  it("restores projects, the active tab and layouts after a restart without arguments (AC-M1-18, AC-M1-14)", async () => {
    await $$(".tab__label")[0]!.click();
    await browser.keys(["Control", "Shift", "d"]); // alpha: hide Documents
    // alpha: the Workspace tab of the left panel (AC-M9-04).
    await $("[aria-label='alpha']").$("button=Workspace").click();
    await browser.waitUntil(() => appJson().active === 0, { timeout: 5_000 });
    await browser.waitUntil(() => projectJson(ALPHA).workspace?.tab === "workspace", {
      timeout: 2_000,
      timeoutMsg: "alpha's left tab was not saved",
    });
    // The debounced write is 500 ms (unit-tested); this only checks that it reaches the file promptly.
    await browser.waitUntil(() => projectJson(ALPHA).layout.documentsVisible === false, {
      timeout: 2_000,
      timeoutMsg: "alpha's project.json was not written within 2 s",
    });
    await restart([]);
    await waitForTabs(2);
    expect(await tabLabels()).toEqual(["alpha", "beta"]);
    expect(await activeLabel()).toBe("alpha");
    expect(await exists("[aria-label='alpha'] .panel--documents")).toBe(false);
    await expect($("[aria-label='alpha']").$("button=Workspace")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect($("[aria-label='beta']").$("button=Files")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("opens a command-line folder in addition to the restored ones and makes it active (AC-M1-21)", async () => {
    await restart([GAMMA]);
    await waitForTabs(3);
    expect(await tabLabels()).toEqual(["alpha", "beta", "gamma"]);
    expect(await activeLabel()).toBe("gamma");
    await browser.waitUntil(() => appJson().projects.length === 3, { timeout: 5_000 });
  });

  it("a second start hands its folders over: an invalid one gives a notice in the running Kodare (AC-M1-21/22, TASK-000057)", async () => {
    // The running app's environment (its private D-Bus bus, HOME, display): the second start must find it there.
    const app = readdirSync("/proc")
      .filter((p) => /^\d+$/.test(p))
      .find((p) => {
        try {
          return readlinkSync(`/proc/${p}/exe`) === E2E_APPLICATION;
        } catch {
          return false;
        }
      });
    expect(app).toBeDefined();
    const env = Object.fromEntries(
      readFileSync(`/proc/${app}/environ`, "utf8")
        .split("\0")
        .filter((kv) => kv.includes("="))
        .map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]),
    );
    const missing = join(E2E_TMP, "no-such-folder");
    const second = spawnSync(E2E_APPLICATION, [missing], {
      env,
      encoding: "utf8",
      timeout: 20_000,
    });
    // Handed over and ended at once (no second window).
    expect(second.status).toBe(0);
    await browser.waitUntil(
      async () =>
        (await $$(".notice__text").map((n) => n.getText())).some(
          (t) =>
            t.startsWith(`Could not open ${missing}`) || t.includes(`${missing} does not exist`),
        ),
      { timeout: 10_000, timeoutMsg: "the running Kodare showed no notice for the invalid folder" },
    );
    expect((await browser.getWindowHandles()).length).toBe(1);
  });

  it("replaces a corrupt project.json with defaults, keeps the corrupt file and shows a notice (AC-M1-16)", async () => {
    await $$(".tab__label")[0]!.click(); // alpha
    await $(".tab--active .tab__close").click();
    await waitForTabs(2);
    // The session is saved 500 ms after a change, and a restart here terminates the app without a final flush.
    await browser.waitUntil(() => appJson().projects.join() === [BETA, GAMMA].join(), {
      timeout: 5_000,
    });
    // Written only after the tab is gone, so no final save can overwrite it.
    writeFileSync(join(ALPHA, ".kodare/project.json"), "{ not json");
    await restart([ALPHA]);
    await waitForTabs(3);
    expect(await activeLabel()).toBe("alpha");
    // Unrecoverable JSON loses the project id too, so the AI workspace's owner record (T-M5-03, D-128) now names
    // another id at this root and adds a notice of its own: look for the project.json one among them.
    const notices = async () => Promise.all(await $$(".notice__text").map((n) => text(n)));
    await browser.waitUntil(async () => (await notices()).some((t) => /project\.json/.test(t)), {
      timeout: 5_000,
      timeoutMsg: "no notice about the corrupt project.json",
    });
    const kept = readdirSync(join(ALPHA, ".kodare")).filter((f) =>
      f.startsWith("project.json.corrupt-"),
    );
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(ALPHA, ".kodare", kept[0]!), "utf8")).toBe("{ not json");
    // Defaults again: Documents (hidden before the corruption) is visible.
    expect(await $("[aria-label='alpha'] .panel--documents").isDisplayed()).toBe(true);
  });

  it("closing the last project shows the empty state with an Open folder action (AC-M1-12)", async () => {
    while ((await $$(".tab")).length > 0) {
      const before = (await $$(".tab")).length;
      await $(".tab--active .tab__close").click();
      await waitForTabs(before - 1);
    }
    await $(".empty__open").waitForDisplayed();
    expect(await text($(".empty__open"))).toMatch(/open folder/i);
    // T-INV-57 (UX-03): the folders just closed are offered again, by their full path.
    await $(`button.recent__folder[title='${ALPHA}']`).waitForDisplayed();
  });
});
