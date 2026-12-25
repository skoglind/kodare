// SIGTERM is what a logout, `kill` or a desktop's "end process" sends: the state is saved without a
// question.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appPids, doubleClick, environOf, killApp, openKodare, refreshFiles } from "../helpers";
import { E2E_APPLICATION, E2E_PROJECTS, E2E_TMP } from "../paths";

const [, BETA, GAMMA] = E2E_PROJECTS as [string, string, string];
const B = "[aria-label='beta']";
const FILE = "close-e2e.md";
const STATE = join(E2E_TMP, "state/kodare");
const tab = () => $(`${B} [role='tab'][data-doc-id='${FILE}']`);

/** `running.<D-Bus name>.json` */
const marked = () => existsSync(STATE) && readdirSync(STATE).some((n) => n.startsWith("running."));
const alive = () => appPids().length > 0;

describe("start and end", () => {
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

    killApp("SIGTERM");
    // SESSION_END_DEADLINE is 3 s; a little more for the process to end.
    const ended = Date.now();
    while (alive() && Date.now() - ended < 8_000) await new Promise((r) => setTimeout(r, 100));
    expect(alive()).toBe(false);
    expect(marked()).toBe(false);

    await openKodare(BETA);
    await $("#app-root").waitForExist({ timeout: 10_000 });
    await $(`.project${B}:not([hidden])`).waitForExist({ timeout: 15_000 });
    await expect(tab()).toExist({ wait: 10_000 });
    // No "did not close properly" notice: the clean exit removed the marker.
    await browser.pause(1_000);
    const notices = await $$(".notice__text").map((n) => n.getText());
    expect(notices.filter((t) => t.includes("did not close properly"))).toEqual([]);
  });

  it("a second start hands its folders over: one opens beside the others and is shown, a missing one gives a notice", async () => {
    // With the private D-Bus bus, HOME and display of the Kodare that runs.
    const missing = join(E2E_TMP, "no-such-folder");
    const { status } = spawnSync(E2E_APPLICATION, [GAMMA, missing], {
      env: environOf(appPids()[0]!),
      timeout: 20_000,
    });
    expect(status).toBe(0);
    await $(`.tab--active .tab__label[title='${GAMMA}']`).waitForExist({ timeout: 10_000 });
    // WebKitWebDriver returns "" from getText() for these buttons although they are displayed.
    const labels = await $$(".tab__label").map((t) => t.getProperty("textContent"));
    expect(labels).toEqual(["alpha", "beta", "gamma"]);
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
});
