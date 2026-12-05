// M2 end-to-end coverage (T-M2-04): two live terminals per project whose PTY size follows the pane.
//
// Terminal text is drawn on a canvas (WebGL) and cannot be read over WebDriver, so the shell itself reports: commands
// typed into a terminal write files into the project folder, which the spec reads. Every spec file gets its own app
// session started with the two folders from wdio.conf.ts.
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { drag, LOCKED } from "../helpers";
import { E2E_APPLICATION, E2E_PROJECTS } from "../paths";
import { Key } from "webdriverio";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";

const recordedCwd = (role: "claude" | "personal"): string | null => {
  const file = join(BETA, ".kodare/project.json");
  if (!existsSync(file)) return null;
  const state = JSON.parse(readFileSync(file, "utf8")) as {
    terminals?: Record<string, { cwd: string | null }>;
  };
  return state.terminals?.[role]?.cwd ?? null;
};

const marker = (name: string) => $(`[role='img'][aria-label='${name}']`);

/**
 * Clicks into the terminal and types `text` followed by Enter, one key per action: WebKitWebDriver drops keys from
 * longer key sequences sent in one action ("upper" arrived as "uper"), while single keys arrive reliably.
 */
async function type(role: "claude" | "personal", text: string) {
  await $(`${B} [data-terminal-role='${role}'] .terminal__xterm`).click();
  for (const ch of text) await browser.keys([ch]);
  await browser.keys(["Enter"]);
}

async function fileText(name: string, timeout = 10_000): Promise<string> {
  const path = join(BETA, name);
  await browser.waitUntil(() => existsSync(path) && readFileSync(path, "utf8").trim() !== "", {
    timeout,
    timeoutMsg: `${name} was not written by the shell`,
  });
  return readFileSync(path, "utf8").trim();
}

/** The terminal's PTY size as the shell sees it; `name` is removed first so an old answer is never read. */
async function sttySize(role: "claude" | "personal", name: string): Promise<[number, number]> {
  rmSync(join(BETA, name), { force: true });
  await type(role, `stty size > ${name} 2>&1`);
  const [rows, cols] = (await fileText(name)).split(/\s+/).map(Number);
  return [rows!, cols!];
}

/**
 * Types `command` (which writes `name`) until the file has been written: keys typed while no shell is listening
 * (e.g. during a restart) are lost, so a single attempt could wait forever. `name` is removed first.
 */
async function retryUntilWritten(role: "claude" | "personal", command: string, name: string) {
  const path = join(BETA, name);
  rmSync(path, { force: true });
  await browser.waitUntil(
    async () => {
      if (!existsSync(path)) await type(role, command);
      return existsSync(path) && readFileSync(path, "utf8").trim() !== "";
    },
    { timeout: 15_000, interval: 1_000, timeoutMsg: `${name} was not written by the shell` },
  );
  return readFileSync(path, "utf8").trim();
}

describe("M2: live terminals", () => {
  before(async () => {
    await $("#app-root").waitForExist({ timeout: 10_000 });
    await $(`${B} [data-terminal-role='claude'] .terminal__xterm`).waitForExist({
      timeout: 10_000,
    });
    await $(`${B} [data-terminal-role='personal'] .terminal__xterm`).waitForExist({
      timeout: 10_000,
    });
  });

  it("each project shows two live terminals, named in a slim header with the folder, no tooltip (AC-M2-13, F14-09, -19)", async () => {
    for (const [role, name] of [
      ["claude", "Claude Code"],
      ["personal", "Personal"],
    ]) {
      const pane = $(`${B} [data-terminal-role='${role}']`);
      expect(await pane.$(".terminal__xterm").getAttribute("title")).toBeFalsy();
      // Shown in capitals by CSS; WebDriver reads the rendered text.
      await expect(pane.$(".terminal__name")).toHaveText(name, { ignoreCase: true });
      // Read from the DOM: WebKit's WebDriver leaves out the text of ellipsis-clipped elements.
      expect(await pane.$(".terminal__dir").getProperty("textContent")).toContain("beta");
    }
  });

  it("runs commands in the project folder, independently in each terminal (AC-M2-01, AC-M2-13)", async () => {
    await type("claude", 'echo "upper:$TERM:$(pwd)" > upper.txt');
    await type("personal", 'echo "lower:$TERM_PROGRAM" > lower.txt');
    expect(await fileText("upper.txt")).toBe(`upper:xterm-256color:${BETA}`);
    expect(await fileText("lower.txt")).toBe("lower:kodare");
  });

  it("the PTY size follows the pane when the split is dragged (AC-M2-16)", async function () {
    // Pointer drags hang while the screen is locked (as in m3): run these with an unlocked session.
    if (LOCKED) this.skip();
    const [rows1, cols1] = await sttySize("claude", "size1.txt");
    expect(rows1).toBeGreaterThan(3);
    expect(cols1).toBeGreaterThan(20);
    await drag(`${B} [aria-label='Resize terminals']`, 0, 120);
    // The new size reaches the PTY once the pane has re-measured: ask again until the rows change.
    let [rows2, cols2] = [rows1, cols1];
    await browser.waitUntil(
      async () => {
        [rows2, cols2] = await sttySize("claude", "size2.txt");
        return rows2 !== rows1;
      },
      { timeout: 20_000, interval: 500, timeoutMsg: "the PTY rows did not change after the drag" },
    );
    expect(cols2).toBe(cols1);
    expect(rows2).toBeGreaterThan(rows1);
  });

  it("a shell that exits is restarted in its directory (AC-M2-22)", async () => {
    await type("personal", "mkdir -p sub && cd sub");
    // The pane checks the shell's directory every 2 s; once it is saved, the pane knows it too.
    await browser.waitUntil(() => recordedCwd("personal") === "sub", {
      timeout: 10_000,
      timeoutMsg: "the personal terminal's directory sub was not recorded",
    });
    await type("personal", "exit");
    // Keys typed before the new shell is listening are lost: retry until the restarted shell answers.
    expect(await retryUntilWritten("personal", "pwd > restarted.txt", "sub/restarted.txt")).toBe(
      join(BETA, "sub"),
    );
  });

  it("the header follows cd out of the project within a status tick; only folders inside are recorded (TASK-000131)", async () => {
    const dir = () =>
      $(`${B} [data-terminal-role='personal'] .terminal__dir`).getProperty("textContent");
    await type("personal", "cd /tmp");
    // One status tick (1 s) plus the IPC: at most ~1 s natively and in the Flatpak.
    await browser.waitUntil(async () => String(await dir()) === "/tmp", {
      timeout: 3_000,
      interval: 100,
      timeoutMsg: "the header did not follow cd /tmp",
    });
    expect(recordedCwd("personal")).toBe("sub");
    await type("personal", "cd -");
    await browser.waitUntil(async () => String(await dir()).endsWith("beta/sub"), {
      timeout: 3_000,
      interval: 100,
      timeoutMsg: "the header did not follow cd back into the project",
    });
  });

  it("a background project keeps running; its tab shows a running job, then unseen output (AC-M2-23, AC-M2-24)", async () => {
    // Long enough to observe the busy marker, which is checked once a second.
    await type("claude", "sleep 6; echo background > bg.txt");
    await $$(".tab__label")[0]!.click(); // alpha
    await marker("A command is running in beta").waitForExist({ timeout: 5_000 });
    // The job finishes in the background: the file appears, the running marker goes, the new prompt is unseen output.
    expect(await fileText("bg.txt")).toBe("background");
    await marker("A command is running in beta").waitForExist({ timeout: 5_000, reverse: true });
    await marker("New output in beta").waitForExist({ timeout: 5_000 });
    await $$(".tab__label")[1]!.click(); // beta again
    await marker("New output in beta").waitForExist({ timeout: 5_000, reverse: true });
  });

  it("records each terminal's directory and restarts there, or in the root with a notice (AC-M2-25)", async () => {
    // personal is in sub/ (previous tests); claude moves into a directory that is renamed away before the restart.
    await type("claude", "mkdir -p moving && cd moving");
    await browser.waitUntil(
      () => recordedCwd("personal") === "sub" && recordedCwd("claude") === "moving",
      { timeout: 10_000, timeoutMsg: "terminal directories were not saved to project.json" },
    );
    renameSync(join(BETA, "moving"), join(BETA, "moved"));

    // Relaunch without arguments: the session (alpha, beta) is restored from app.json.
    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [] },
    } as WebdriverIO.Capabilities);
    await $("#app-root").waitForExist({ timeout: 10_000 });
    await $(`${B} [data-terminal-role='personal'] .terminal__xterm`).waitForExist({
      timeout: 10_000,
    });
    if (String(await $(".tab--active .tab__label").getProperty("textContent")) !== "beta") {
      await $$(".tab__label")[1]!.click();
    }
    await type("personal", "pwd > after-restart.txt");
    expect(await fileText("sub/after-restart.txt")).toBe(join(BETA, "sub"));
    await type("claude", "pwd > claude-after-restart.txt");
    expect(await fileText("claude-after-restart.txt")).toBe(BETA);
    const notices = await $$(".notice__text").map((n) => n.getProperty("textContent"));
    expect(notices.map(String)).toContainEqual(
      "The terminal's last directory moving no longer exists; it starts in the project root.",
    );
  });

  it("a click outside text fields gives the typing focus back to the terminal; its header and Ctrl+Shift+T focus it (T-UX-01)", async () => {
    // From the test above: personal is in sub/, claude in the project root, so `pwd` tells which shell got the keys.
    const keys = async (text: string) => {
      for (const ch of text) await browser.keys([ch]);
      await browser.keys(["Enter"]);
    };
    // Which terminal has the keyboard (checked before typing, so a failure says where the focus went).
    const focused = () =>
      browser.execute(
        () =>
          document.activeElement?.closest<HTMLElement>("[data-terminal-role]")?.dataset
            .terminalRole ?? document.activeElement?.tagName,
      );
    // A click on the left panel's Workspace tab (a button) after typing in Personal: the keys still reach Personal.
    await $(`${B} [data-terminal-role='personal'] .terminal__xterm`).click();
    await $(`${B} [id^='left-tab-'][id$='-workspace']`).click();
    expect(await focused()).toBe("personal");
    await keys("pwd > focus-tab.txt");
    expect(await fileText("sub/focus-tab.txt")).toBe(join(BETA, "sub"));
    // The statusbar's clock (text): the same.
    await $(".statusbar__clock").click();
    expect(await focused()).toBe("personal");
    await keys("pwd > focus-statusbar.txt");
    expect(await fileText("sub/focus-statusbar.txt")).toBe(join(BETA, "sub"));
    await $(`${B} [id^='left-tab-'][id$='-files']`).click();
    // A click on the Claude pane's header focuses its terminal, not the pane.
    await $(`${B} [data-terminal-role='claude'] .terminal__header`).click();
    expect(await focused()).toBe("claude");
    await keys("pwd > focus-header.txt");
    expect(await fileText("focus-header.txt")).toBe(BETA);
    // Ctrl+Shift+T from the Personal terminal focuses the Claude terminal.
    await $(`${B} [data-terminal-role='personal'] .terminal__xterm`).click();
    await browser.keys(["Control", "Shift", "t"]);
    await keys("pwd > focus-shortcut.txt");
    expect(await fileText("focus-shortcut.txt")).toBe(BETA);
  });

  it("terminals find kodare-decision through a private folder and keep the user's PATH order (T-INV-02, BUG-04)", async () => {
    await type("claude", 'command -v kodare-decision > which.txt; printf %s "$PATH" > path.txt');
    expect(await fileText("which.txt")).toMatch(/\/kodare\/bin\/kodare-decision$/);
    const [first, ...rest] = (await fileText("path.txt")).split(":");
    expect(first).toMatch(/\/kodare\/bin$/);
    // The folder of Kodare's executable is not put before the user's entries any more.
    const appDir = E2E_APPLICATION.slice(0, E2E_APPLICATION.lastIndexOf("/"));
    expect(rest[0]).not.toBe(appDir);
  });

  it("Ctrl+Shift+F finds text in the scrollback and counts it; Escape returns to the terminal (T-INV-58)", async () => {
    const pane = `${B} [data-terminal-role='personal']`;
    // The needle is printed, not typed: the command line holds `k%sw`, the output `k7w` three times.
    await type("personal", "printf 'k%sw\\n' 7 7 7");
    await browser.keys(["Control", "Shift", "f"]);
    const field = $(`${pane} input[aria-label='Find in terminal']`);
    await field.waitForExist({ timeout: 5000 });
    expect(await browser.execute(() => document.activeElement?.getAttribute("aria-label"))).toBe(
      "Find in terminal",
    );
    for (const ch of "k7w") await browser.keys([ch]);
    const status = $(`${pane} .terminal-find [role='status']`);
    await browser.waitUntil(async () => /(of 3|3 matches)$/.test(await status.getText()), {
      timeout: 5000,
      timeoutMsg: "the find bar did not count three matches",
    });
    await browser.keys(["Escape"]);
    await field.waitForExist({ reverse: true, timeout: 5000 });
    expect(
      await browser.execute(
        () =>
          document.activeElement?.closest<HTMLElement>("[data-terminal-role]")?.dataset
            .terminalRole,
      ),
    ).toBe("personal");
  });

  it("Ctrl+C/Z/D/R/L, Alt and F keys reach the shell as their bytes (AC-M2-19, TASK-000015)", async () => {
    // The terminal reads exactly the keys' 12 bytes in raw mode (so none acts on the shell meanwhile) into a file.
    const path = join(BETA, "keys.bin");
    rmSync(path, { force: true });
    // An absolute path: an earlier test left this terminal in beta/sub.
    await type("personal", `stty raw -echo; timeout 8 head -c 12 > ${path}; stty sane`);
    await browser.pause(500);
    await browser.keys(["Control", "r"]);
    await browser.keys(["Control", "l"]);
    await browser.keys(["Alt", "x"]);
    await browser.keys([Key.F5]);
    await browser.keys(["Control", "c"]);
    await browser.keys(["Control", "z"]);
    await browser.keys(["Control", "d"]);
    await browser.waitUntil(() => existsSync(path) && readFileSync(path).length >= 12, {
      timeout: 10_000,
      timeoutMsg: `the keys did not arrive: ${existsSync(path) ? readFileSync(path).toString("hex") : "no file"}`,
    });
    expect(readFileSync(path).toString("hex")).toBe("120c1b781b5b31357e031a04");
    rmSync(path, { force: true });
  });
});
