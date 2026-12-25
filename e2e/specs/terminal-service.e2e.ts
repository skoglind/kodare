// The terminals in a service of their own: Kodare's window is killed, and the next one goes on with the very same Claude
// Code, as it does after a close that keeps it. The end of the session ends both.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  appPids,
  closeAsTheUserDoes,
  killApp,
  openKodare,
  servicePids,
  setGlobal,
  standIn,
  typeKeys,
} from "../helpers";
import { E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const FAKE = join(E2E_TMP, "fake-service");
const PANE = ".project[aria-label='beta']:not([hidden]) [data-terminal-role='claude']";

/** `starts`: a line for each start; `lines`: what was typed to it. */
const fakeClaude = () => `#!/bin/sh
[ -t 0 ] || exit 0
[ "$(pwd -P)" = '${realpathSync(BETA)}' ] || exit 0
echo $$ >> '${FAKE}/starts'
echo first-line-of-the-fake
while read -r line; do echo "$line" >> '${FAKE}/lines'; done
`;

const read = (name: string) =>
  existsSync(join(FAKE, name)) ? readFileSync(join(FAKE, name), "utf8").trim() : "";

const alive = (pid: number) => existsSync(`/proc/${pid}`);

const open = () => openKodare(BETA);

async function type(line: string) {
  await $(`${PANE} .terminal__xterm`).waitForExist({ timeout: 15_000 });
  await browser.waitUntil(
    async () => {
      await $(`${PANE} .terminal__xterm`).click();
      await typeKeys(line);
      await browser.keys(["Enter"]);
      await browser.pause(300);
      return read("lines").split("\n").includes(line);
    },
    { timeout: 10_000, interval: 500, timeoutMsg: `"${line}" did not reach Claude Code` },
  );
}

describe("the terminals' service", () => {
  before(async () => {
    mkdirSync(FAKE, { recursive: true });
    standIn("claude", fakeClaude());
    setGlobal("terminal", "service", true);
    await open();
    await browser.waitUntil(() => read("starts") !== "", {
      timeout: 15_000,
      timeoutMsg: "the fake Claude Code did not start",
    });
  });

  after(() => {
    setGlobal("terminal", "service", false);
    standIn("claude");
  });

  it("goes on with the same Claude Code after its window was killed", async () => {
    expect(servicePids()).toHaveLength(1);
    await type("before");
    const claude = Number(read("starts"));
    const [service] = servicePids();

    killApp("SIGKILL");
    await browser.waitUntil(() => appPids().length === 0, { timeout: 10_000 });
    expect(alive(claude)).toBe(true);
    expect(servicePids()).toEqual([service]);

    await open();
    await type("after");
    expect(read("starts")).toBe(String(claude));
    expect(servicePids()).toEqual([service]);
    await expect($("[aria-label='beta'] [aria-label='Interrupted session']")).not.toExist();
    // Its text from before is there too, as the find bar says.
    await browser.keys(["Control", "Shift", "f"]);
    const field = $(`${PANE} .terminal-find__field`);
    await field.waitForDisplayed({ timeout: 5_000 });
    await typeKeys("first-line-of-the-fake");
    const status = $(`${PANE} .terminal-find [role='status']`);
    await browser.waitUntil(async () => /(of 1|1 match)$/.test(await status.getText()), {
      timeout: 5_000,
      timeoutMsg: "the terminal has not kept its text",
    });
    await browser.keys(["Escape"]);
  });

  it("asks at the close whether it goes on, and nothing is typed or ended when it does", async () => {
    const typed = read("lines");
    const claude = Number(read("starts"));
    const [service] = servicePids();
    const question = () => $("[role='alertdialog']");
    closeAsTheUserDoes("beta — Kodare");
    await question().waitForExist({ timeout: 10_000 });
    await expect(question()).toHaveText(expect.stringContaining("Keep the terminals running"));
    await question().$("button=Cancel").click();
    await question().waitForExist({ reverse: true, timeout: 5_000 });
    expect(appPids()).toHaveLength(1);

    closeAsTheUserDoes("beta — Kodare");
    await question().waitForExist({ timeout: 10_000 });
    await question().$("button=Keep running").click();
    await browser.waitUntil(() => appPids().length === 0, { timeout: 15_000 });
    expect(alive(claude)).toBe(true);
    expect(servicePids()).toEqual([service]);
    expect(read("lines")).toBe(typed);

    await open();
    await type("after-the-close");
    expect(read("starts")).toBe(String(claude));
    await browser.waitUntil(
      async () => (await $("body").getText()).includes("went on while Kodare was closed"),
      { timeout: 5_000, timeoutMsg: "nothing says that the terminals went on" },
    );
  });

  it("ends with Kodare at the end of the session, also without a question", async () => {
    const claude = Number(read("starts"));
    killApp("SIGTERM");
    await browser.waitUntil(
      () => appPids().length === 0 && servicePids().length === 0 && !alive(claude),
      { timeout: 15_000, timeoutMsg: "something is left after Kodare closed" },
    );
    rmSync(join(FAKE, "starts"));
    // For the session's end.
    setGlobal("terminal", "service", false);
    await open();
    await browser.waitUntil(() => read("starts") !== "", { timeout: 15_000 });
    expect(servicePids()).toHaveLength(0);
  });
});
