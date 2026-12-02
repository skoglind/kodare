// A close from outside (TASK-000015: BL-07, gap M1-01, AC-M1-20): SIGTERM — what a logout, `kill` or a desktop's
// "end process" sends — saves the state and ends Kodare cleanly (S-B5: the frontend flushes without asking, at most
// SESSION_END_DEADLINE). The running marker goes (T-INV-16), so the next start says nothing about a crash, and the tab
// that was open comes back.
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { doubleClick, refreshFiles } from "../helpers";
import { E2E_APPLICATION, E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const FILE = "close-e2e.md";
const STATE = join(E2E_TMP, "state/kodare");
const tab = () => $(`${B} [role='tab'][data-doc-id='${FILE}']`);

/** Kodare's running marker (`running.<D-Bus name>.json`) is there. */
const marked = () => existsSync(STATE) && readdirSync(STATE).some((n) => n.startsWith("running."));
/** The app under test still runs. */
const alive = () => spawnSync("pgrep", ["-f", `^${E2E_APPLICATION}`]).status === 0;

describe("a close from outside (BL-07, AC-M1-20)", () => {
  before(() => {
    writeFileSync(join(BETA, FILE), "# Kept open\n");
  });

  after(() => {
    rmSync(join(BETA, FILE), { force: true });
  });

  it("SIGTERM saves the state and ends cleanly; the next start restores the tab and reports no crash", async () => {
    await $(`.project${B}:not([hidden])`).waitForExist({ timeout: 15_000 });
    await refreshFiles(B);
    const row = $(`${B} [role='tree'][aria-label='Files'] [data-path='${FILE}']`);
    await row.waitForExist({ timeout: 5_000 });
    await doubleClick(row);
    await tab().waitForExist({ timeout: 5_000 });
    expect(marked()).toBe(true);

    spawnSync("pkill", ["-TERM", "-f", `^${E2E_APPLICATION}`]);
    // S-B5: flushed and closed within SESSION_END_DEADLINE (3 s); a little more for the process to end.
    const ended = Date.now();
    while (alive() && Date.now() - ended < 8_000) await new Promise((r) => setTimeout(r, 100));
    expect(alive()).toBe(false);
    expect(marked()).toBe(false);

    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [BETA] },
    } as WebdriverIO.Capabilities);
    await $("#app-root").waitForExist({ timeout: 10_000 });
    await $(`.project${B}:not([hidden])`).waitForExist({ timeout: 15_000 });
    await expect(tab()).toExist({ wait: 10_000 });
    // No "did not close properly" notice: the marker was removed by the clean exit.
    await browser.pause(1_000);
    const notices = await $$(".notice__text").map((n) => n.getText());
    expect(notices.filter((t) => t.includes("did not close properly"))).toEqual([]);

    // Closed again, so later specs restore no tab whose file is gone.
    await $(`${B} [aria-label='Close ${FILE}']`).click();
    await expect(tab()).not.toExist({ wait: 5_000 });
  });
});
