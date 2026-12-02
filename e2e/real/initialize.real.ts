// TASK-000086 with the real Claude Code: the AC-M8-16 flow as the user ran it — a folder new to Kodare is set up,
// Claude Code starts with the resume line and answers (with options), and once it waits for the user, Settings ›
// This project › Integration › Initialize… gives it the line. The user saw a refusal although Claude Code was idle;
// the question now says why in itself, which this run records (report and screenshots in E2E_TMP/real-out).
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
/** The statusbar's Claude field ("Claude: 1 waiting" once Claude Code waits for the user, by its hooks). */
const widgetText = () =>
  browser.execute(() => document.querySelector(".statusbar")?.textContent ?? "");

describe("Initialize with the real Claude Code (TASK-000086)", () => {
  after(() => {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "report.txt"), `${report.join("\n")}\n`);
  });

  it("set up, Claude Code answers the resume line, then Initialize… gives it the line", async () => {
    await $(`.project${P}:not([hidden])`).waitForExist({ timeout: 30_000 });
    const setup = $(".notice-strip .setup-offer");
    await setup.waitForDisplayed({ timeout: 20_000 });
    await clickElement(setup.$("button=Set up"));
    note("set up");
    // A folder new to Kodare: the terminals wait for "Trust and start" (trusted, so Claude Code gets the resume line).
    const gate = $(`${P} [data-terminal-role='claude'] .terminal-gate`);
    await gate.waitForDisplayed({ timeout: 20_000 });
    await clickElement(gate.$("button=Trust and start"));
    note("trust and start");
    // A folder new to Claude Code: its own trust question comes first, with "No, exit" chosen; Down, then Enter.
    await browser.pause(12_000);
    await shot("01-claude-trust");
    // A real click on the terminal gives xterm the keyboard focus (a script's focus() does not reach it).
    await $(`${P} [data-terminal-role='claude'] .xterm-screen`).click();
    await browser.keys("ArrowDown");
    await browser.pause(700);
    await browser.keys("Enter");
    note("Down + Enter: Claude Code trusts the folder");
    await browser.pause(5_000);
    await shot("02-after-trust");
    // The resume line runs; wait until Claude Code waits for the user again.
    try {
      await browser.waitUntil(async () => /Claude: \d+ waiting/.test(await widgetText()), {
        timeout: 240_000,
        interval: 2_000,
        timeoutMsg: "Claude Code never came back to waiting for you",
      });
    } catch (e) {
      note(`statusbar at the time-out: ${(await widgetText()).slice(0, 300)}`);
      await shot("02-timeout");
      throw e;
    }
    // As a user may: keys in the idle, empty prompt (Down, Enter) — an Enter that submits nothing.
    await $(`${P} [data-terminal-role='claude'] .xterm-screen`).click();
    await browser.keys("ArrowDown");
    await browser.pause(300);
    await browser.keys("Enter");
    note("Down + Enter in the idle, empty prompt");
    await browser.pause(3_000);
    note(`statusbar: ${(await widgetText()).slice(0, 200)}`);
    await shot("02-idle");
    // Settings › This project › Integration › Initialize….
    await $(P).$("[role='tablist'][aria-label='Right panel']").$("button=Settings").click();
    const init = $(P).$("button=Initialize…");
    await init.waitForDisplayed({ timeout: 20_000 });
    await clickElement(init);
    const ask = $("[role='alertdialog']");
    await ask.waitForDisplayed({ timeout: 20_000 });
    note(`question: ${(await ask.getText()).replace(/\s+/g, " ").slice(0, 400)}`);
    await shot("03-question");
    const send = ask.$("button=Send to Claude Code");
    if (!(await send.isExisting())) {
      note("no Send button (the question explains why)");
      throw new Error("Initialize offered no Send to Claude Code with Claude Code idle");
    }
    await clickElement(send);
    // Sent: the question closes and a green notice says so; refused: the question stays with the reason.
    await browser.waitUntil(
      async () =>
        !(await ask.isExisting()) ||
        (await $("[role='alertdialog'] .dialog-card__error").isExisting()),
      { timeout: 30_000, interval: 500, timeoutMsg: "neither sent nor refused within 30 s" },
    );
    await shot("04-after-send");
    const refused = $("[role='alertdialog'] .dialog-card__error");
    if (await refused.isExisting()) {
      const why = await refused.getText();
      note(`REFUSED: ${why}`);
      const trace = await browser.execute(
        () =>
          (
            globalThis as unknown as { kodareClaudeInputTrace?: () => string[] }
          ).kodareClaudeInputTrace?.() ?? [],
      );
      for (const line of trace) note(`trace: ${line}`);
      throw new Error(`Kodare refused to give the idle Claude Code the line: ${why}`);
    }
    note("sent: the question closed");
  });
});
