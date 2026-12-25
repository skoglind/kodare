// Terminal text is drawn on a canvas (WebGL), which WebDriver cannot read: commands typed into a
// terminal write files into the project folder, which the spec reads.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { drag, LOCKED, typeKeys } from "../helpers";
import { E2E_PROJECTS } from "../paths";
import { Key } from "webdriverio";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";

/**
 * One key per action, then Enter: WebKitWebDriver drops keys from longer sequences ("upper" arrived
 * as "uper").
 */
async function type(role: "claude" | "personal", text: string) {
  await $(`${B} [data-terminal-role='${role}'] .terminal__xterm`).click();
  await typeKeys(text);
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

/** As the shell sees it; `name` is removed first, so an old answer is never read. */
async function sttySize(role: "claude" | "personal", name: string): Promise<[number, number]> {
  rmSync(join(BETA, name), { force: true });
  await type(role, `stty size > ${name} 2>&1`);
  const [rows, cols] = (await fileText(name)).split(/\s+/).map(Number);
  return [rows!, cols!];
}

describe("live terminals", () => {
  before(async () => {
    await $("#app-root").waitForExist({ timeout: 10_000 });
    await $(`${B} [data-terminal-role='claude'] .terminal__xterm`).waitForExist({
      timeout: 10_000,
    });
    await $(`${B} [data-terminal-role='personal'] .terminal__xterm`).waitForExist({
      timeout: 10_000,
    });
  });

  it("runs commands in the project folder, independently in each terminal", async () => {
    await type("claude", 'echo "upper:$TERM:$(pwd)" > upper.txt');
    await type("personal", 'echo "lower:$TERM_PROGRAM" > lower.txt');
    expect(await fileText("upper.txt")).toBe(`upper:xterm-256color:${BETA}`);
    expect(await fileText("lower.txt")).toBe("lower:kodare");
  });

  it("the PTY size follows the pane when the split is dragged", async function () {
    // Pointer drags hang while the screen is locked.
    if (LOCKED) this.skip();
    const [rows1, cols1] = await sttySize("claude", "size1.txt");
    expect(rows1).toBeGreaterThan(3);
    expect(cols1).toBeGreaterThan(20);
    await drag(`${B} [aria-label='Resize terminals']`, 0, 120);
    // The new size reaches the PTY once the pane has re-measured.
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

  it("Ctrl+C/Z/D/R/L, Alt and F keys reach the shell as their bytes", async () => {
    // In raw mode, so no key acts on the shell; the keys are 12 bytes.
    const path = join(BETA, "keys.bin");
    rmSync(path, { force: true });
    await type("personal", `stty raw -echo; timeout 8 head -c 12 > ${path}; stty sane`);
    // The shell makes the file as it starts `head`, with the terminal raw already.
    await browser.waitUntil(() => existsSync(path), { timeout: 5_000, interval: 50 });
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
