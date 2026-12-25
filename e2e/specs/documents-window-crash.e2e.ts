// The Documents window's web process is killed with unsaved text: its draft stays, and the text is there when Kodare
// starts again. The driver's session ends with any page of the app, so nothing is seen in between.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  appPids,
  clickElement,
  doubleClick,
  killApp,
  openKodare,
  refreshFiles,
  row,
  secondWindow,
  typeKeys,
  webPids,
} from "../helpers";
import { E2E_APP_OUTPUT, E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const DIR = "dw-crash";
const FILE = `${DIR}/kept.txt`;
const DRAFTS = join(E2E_TMP, "state/kodare/drafts");
const CARD = ".notice-strip [aria-label='Recover unsaved changes']";
const contents = () => $(".cm-content[aria-label='Contents of kept.txt']");

/** The texts of the drafts of the file, from disk. */
function drafts(): string[] {
  if (!existsSync(DRAFTS)) return [];
  return readdirSync(DRAFTS, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => {
      try {
        const d = JSON.parse(readFileSync(join(DRAFTS, f), "utf8")) as {
          path: string | null;
          text: string;
        };
        return d.path === FILE ? [d.text] : [];
      } catch {
        // Replaced or deleted meanwhile.
        return [];
      }
    });
}

const draftWith = (text: string) =>
  browser.waitUntil(() => drafts().some((d) => d.includes(text)), {
    timeout: 15_000,
    timeoutMsg: `no draft on disk holds "${text}"`,
  });

async function typeAtEnd(text: string) {
  await $(".documents__modes").$("button=Edit").click();
  await contents().waitForExist({ timeout: 5_000 });
  await contents().click();
  await browser.keys(["Control", "End"]);
  await typeKeys(text);
}

describe("the Documents window's web process ends with unsaved text", () => {
  let main = "";
  let docs = "";
  let own: number[] = [];

  before(async () => {
    mkdirSync(join(BETA, DIR), { recursive: true });
    writeFileSync(join(BETA, FILE), "on disk\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await $(`.project${B}:not([hidden])`).waitForExist({ timeout: 10_000 });
    main = await browser.getWindowHandle();
    const others = webPids();
    await clickElement($(`${B} button[aria-label='Open the Documents window']`));
    docs = await secondWindow(main, "the Documents window did not open");
    await browser.switchToWindow(docs);
    await $("[data-testid='documents-window-project']").waitForExist({ timeout: 10_000 });
    own = webPids().filter((pid) => !others.includes(pid));
    await browser.switchToWindow(main);
    await refreshFiles(B);
    await row(DIR).waitForExist({ timeout: 10_000 });
    await row(DIR).click();
    await row(FILE).waitForExist({ timeout: 5_000 });
  });

  after(() => rmSync(join(BETA, DIR), { recursive: true, force: true }));

  it("the draft stays, and the text comes back when Kodare starts again", async () => {
    await doubleClick(row(FILE));
    await browser.switchToWindow(docs);
    await expect($(`[role='tab'][data-doc-id='${FILE}']`)).toExist({ wait: 10_000 });
    await typeAtEnd("before");
    await draftWith("before");
    // The main window's process is another one, and goes on.
    expect(own.length).toBeGreaterThan(0);
    for (const pid of own) process.kill(pid, "SIGKILL");
    await browser.waitUntil(
      () =>
        readFileSync(E2E_APP_OUTPUT, "utf8").includes("the Documents window's web process ended"),
      { timeout: 10_000, timeoutMsg: "Kodare did not notice that the page ended" },
    );
    expect(appPids().length).toBeGreaterThan(0);
    // The page is loaded again and restores its tabs meanwhile.
    await new Promise((r) => setTimeout(r, 3_000));
    expect(drafts().filter((d) => d.includes("before"))).toHaveLength(1);
    killApp("SIGKILL");
    await openKodare(BETA);
    await browser.waitUntil(
      async () => {
        for (const w of await browser.getWindowHandles()) {
          await browser.switchToWindow(w);
          if ((await $(CARD).isExisting()) && (await $(CARD).getText()).includes("kept.txt"))
            return true;
          if ((await contents().isExisting()) && (await contents().getText()).includes("before"))
            return true;
        }
        return false;
      },
      { timeout: 20_000, timeoutMsg: "no window offers or shows the text" },
    );
    expect(readFileSync(join(BETA, FILE), "utf8")).toBe("on disk\n");
  });
});
