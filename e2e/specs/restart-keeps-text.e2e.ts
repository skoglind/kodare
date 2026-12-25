// Kodare is killed, or closed, and started again: all is where the user left it, without a question.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  appPids,
  closeAsTheUserDoes,
  contents,
  doubleClick,
  killApp,
  openKodare,
  refreshFiles,
  row,
  tab,
  typeKeys,
  windows,
} from "../helpers";
import { E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const search = () => $(`${B} input[aria-label='Search in files']`);
const DRAFTS = join(E2E_TMP, "state/kodare/drafts");

const drafts = () =>
  existsSync(DRAFTS)
    ? readdirSync(DRAFTS, { recursive: true, encoding: "utf8" }).filter((f) =>
        /[0-9a-f]{64}\.json$/.test(f),
      )
    : [];

async function edit(title: string) {
  await $(`${B} .documents__modes`).$("button=Edit").click();
  await contents(title).waitForExist({ timeout: 5_000 });
  await contents(title).click();
}

/** What the user sees of the documents and the search. */
const shown = () =>
  browser.execute(() => {
    const all = (selector: string) => [
      ...document.querySelectorAll<HTMLElement>(`[aria-label='beta'] ${selector}`),
    ];
    return {
      project: document.querySelector(".tab--active .tab__label")?.textContent,
      tabs: all("[role='tab'][data-doc-id]").map((t) => t.dataset.docId),
      active: all("[role='tab'][data-doc-id][aria-selected='true']").map((t) => t.dataset.docId),
      focus: document.activeElement?.getAttribute("aria-label"),
      line: all(".cm-activeLine").map((l) => l.textContent),
      // The scroll is kept as the line at the top.
      top: all(".cm-line").find((l) => {
        const scroller = l.closest(".cm-scroller")!.getBoundingClientRect();
        return l.getBoundingClientRect().bottom > scroller.top + 2;
      })?.textContent,
      search: all("input[aria-label='Search in files']").map((i) => (i as HTMLInputElement).value),
      hits: all(".search-results__status").map((s) => s.textContent),
    };
  });

describe("a restart", () => {
  before(async () => {
    mkdirSync(join(BETA, "back"), { recursive: true });
    const lines = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`);
    writeFileSync(join(BETA, "back/long.txt"), lines.join("\n"));
    writeFileSync(join(BETA, "back/short.txt"), "zebra-back\n");
    await $(`.tab__label[title='${BETA}']`).click();
    await refreshFiles(B);
    await row("back").click();
    for (const file of ["back/long.txt", "back/short.txt"]) {
      await row(file).waitForExist({ timeout: 5_000 });
      await doubleClick(row(file));
      await tab(file).waitForExist({ timeout: 5_000 });
    }
  });

  it("brings back the tabs, the cursor, the scroll, the search, the unsaved text and the focus", async () => {
    await edit("short.txt");
    await browser.keys(["Control", "End"]);
    await typeKeys("unsaved");
    await browser.keys(["Control", "n"]);
    await contents("Untitled-1").waitForExist({ timeout: 5_000 });
    await contents("Untitled-1").click();
    await typeKeys("fresh");
    await search().click();
    await search().setValue("zebra-back");
    await expect($(`${B} .search-results__status`)).toHaveText("1 match");
    await tab("back/long.txt").click();
    await edit("long.txt");
    await browser.keys(["Control", "End"]);
    for (let i = 0; i < 3; i++) await browser.keys("ArrowUp");
    await browser.waitUntil(async () => (await shown()).line.join() === "line 297", {
      timeout: 5_000,
      timeoutMsg: "the cursor is not on line 297",
    });
    // The view is written within 10 s, a draft 2 s after the last change.
    await browser.waitUntil(
      () => {
        const { view } = JSON.parse(readFileSync(join(BETA, ".kodare/project.json"), "utf8")) as {
          view?: {
            kept?: Record<string, unknown>;
            tabs?: Record<string, { editor?: { sel?: number[] } }>;
          };
        };
        return (
          view?.kept?.search === "zebra-back" &&
          view.kept.focus === "editor" &&
          view.tabs?.["back/long.txt"]?.editor?.sel?.[0] === 297 &&
          drafts().length === 2
        );
      },
      { timeout: 20_000, timeoutMsg: "the view or the drafts were not written" },
    );
    const before = await shown();

    killApp("SIGKILL");
    await openKodare();
    await $("#app-root").waitForExist({ timeout: 10_000 });
    let after: Awaited<ReturnType<typeof shown>> | null = null;
    await browser
      .waitUntil(async () => JSON.stringify((after = await shown())) === JSON.stringify(before), {
        timeout: 15_000,
      })
      .catch(() => expect(after).toEqual(before));

    await expect($(".notice-strip [aria-label='Recover unsaved changes']")).not.toExist();
    await tab("back/short.txt").click();
    await expect(contents("short.txt")).toHaveText(expect.stringContaining("unsaved"));
    await tab("/untitled/1").click();
    await expect(contents("Untitled-1")).toHaveText("fresh");
    // Only Save writes the file.
    expect(readFileSync(join(BETA, "back/short.txt"), "utf8")).toBe("zebra-back\n");
  });

  it("an ordinary close asks nothing about unsaved text, which is back with the Documents window", async () => {
    await tab("back/short.txt").click();
    await contents("short.txt").click();
    await browser.keys(["Control", "End"]);
    // Typed just before the close: no draft of it is on disk yet.
    await typeKeys(" and more");
    const main = await browser.getWindowHandle();
    await browser.execute(() => {
      void (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__.invoke("documents_window_open", {});
    });
    await windows(2, "the Documents window did not open");
    await browser.switchToWindow(main);
    closeAsTheUserDoes("beta — Kodare");
    await browser
      .waitUntil(() => appPids().length === 0, { timeout: 15_000 })
      .catch(async () => {
        const asked = await $("[role='alertdialog'], [role='dialog']");
        throw new Error(
          `Kodare did not close: ${(await asked.isExisting()) ? await asked.getText() : "no question"}`,
        );
      });

    await openKodare();
    await windows(2, "the Documents window did not open again");
    for (const handle of await browser.getWindowHandles()) {
      await browser.switchToWindow(handle);
      if (await $("#app-root .tab").isExisting()) break;
    }
    await tab("back/short.txt").waitForExist({ timeout: 10_000 });
    await tab("back/short.txt").click();
    await expect(contents("short.txt")).toHaveText(expect.stringContaining("unsaved and more"));
    await expect($(".notice-strip [aria-label='Recover unsaved changes']")).not.toExist();
    await tab("/untitled/1").click();
    await expect(contents("Untitled-1")).toHaveText("fresh");
    expect(readFileSync(join(BETA, "back/short.txt"), "utf8")).toBe("zebra-back\n");
  });
});
