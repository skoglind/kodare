// Initialize with the real Claude Code: a folder new to Kodare is set up, Claude Code answers the
// resume line, and once it waits, Settings › Project › Kodare in this project › Fill it in… gives it the
// line. Report and screenshots in E2E_TMP/real-out.
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { clickElement } from "../helpers";
import { E2E_TMP } from "../paths";
import { REAL_PROJECT } from "../real.conf";

const P = `[aria-label='${basename(REAL_PROJECT)}']`;
const OUT = join(E2E_TMP, "real-out");
const report: string[] = [];
const note = (line: string) => {
  report.push(`${new Date().toISOString()} ${line}`);
  console.log(`REAL ${line}`);
};
const shot = async (name: string) => {
  mkdirSync(OUT, { recursive: true });
  await browser.saveScreenshot(join(OUT, `${name}.png`));
};
/** What the project's tab says of Claude Code, by its hooks. */
const mark = () =>
  browser.execute(() =>
    [...document.querySelectorAll(".tab--active .tab__marker")]
      .map((m) => m.getAttribute("aria-label"))
      .join("; "),
  );

describe("Initialize with the real Claude Code", () => {
  after(() => {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "report.txt"), `${report.join("\n")}\n`);
  });

  it("set up, Claude Code answers the resume line, then Fill it in… gives it the line", async () => {
    await $(`.project${P}:not([hidden])`).waitForExist({ timeout: 30_000 });
    // Trusted, so Claude Code gets the resume line.
    const trust = $(".notice-strip .trust-notice");
    await trust.waitForDisplayed({ timeout: 20_000 });
    await clickElement(trust.$("button=Trust"));
    note("trusted");
    // Claude Code waits for this answer.
    const setup = $(".notice-strip .setup-offer");
    await setup.waitForDisplayed({ timeout: 20_000 });
    await clickElement(setup.$("button=Set up"));
    note("set up");
    // Claude Code's own trust question, with "No, exit" chosen: Down, then Enter.
    await browser.pause(12_000);
    await shot("01-claude-trust");
    // A real click: a script's focus() does not reach xterm.
    await $(`${P} [data-terminal-role='claude'] .xterm-screen`).click();
    await browser.keys("ArrowDown");
    await browser.pause(700);
    await browser.keys("Enter");
    note("Down + Enter: Claude Code trusts the folder");
    await browser.pause(5_000);
    await shot("02-after-trust");
    try {
      await browser.waitUntil(async () => /waiting/i.test(await mark()), {
        timeout: 240_000,
        interval: 2_000,
        timeoutMsg: "Claude Code never came back to waiting for you",
      });
    } catch (e) {
      note(`the tab's mark at the time-out: ${await mark()}`);
      await shot("02-timeout");
      throw e;
    }
    // As a user may: an Enter that submits nothing.
    await $(`${P} [data-terminal-role='claude'] .xterm-screen`).click();
    await browser.keys("ArrowDown");
    await browser.pause(300);
    await browser.keys("Enter");
    note("Down + Enter in the idle, empty prompt");
    await browser.pause(3_000);
    note(`the tab's mark: ${await mark()}`);
    await shot("02-idle");
    await $(P).$("[role='tablist'][aria-label='Right panel']").$("button=Settings").click();
    const init = $(P).$("button=Fill it in…");
    await init.waitForDisplayed({ timeout: 20_000 });
    await clickElement(init);
    const ask = $("[role='alertdialog']");
    await ask.waitForDisplayed({ timeout: 20_000 });
    note(`question: ${(await ask.getText()).replace(/\s+/g, " ").slice(0, 400)}`);
    await shot("03-question");
    const send = ask.$("button=Send");
    if (!(await send.isExisting())) {
      note("no Send button (the question explains why)");
      throw new Error("Fill it in… offered no Send to Claude Code with Claude Code idle");
    }
    await clickElement(send);
    // Sent: the question closes; refused: it stays with the reason.
    await browser.waitUntil(
      async () =>
        !(await ask.isExisting()) || (await $("[role='alertdialog'] .error-line").isExisting()),
      { timeout: 30_000, interval: 500, timeoutMsg: "neither sent nor refused within 30 s" },
    );
    await shot("04-after-send");
    const refused = $("[role='alertdialog'] .error-line");
    if (await refused.isExisting()) {
      const why = await refused.getText();
      note(`REFUSED: ${why}`);
      throw new Error(`Kodare refused to give the idle Claude Code the line: ${why}`);
    }
    note("sent: the question closed");
  });
});
