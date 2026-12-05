// Helpers shared by the E2E specs. Not a spec itself: wdio.conf.ts only runs specs/*.e2e.ts.

/**
 * A run on a locked host screen (`E2E_DISPLAY=host E2E_ALLOW_LOCKED=1`, D-048): WebDriver pointer actions and
 * screenshots hang there, so a double click is dispatched as a DOM event instead, and checks that need a pointer drag
 * or a screenshot are skipped. Never set on the default virtual display (D-156), which has no lock screen.
 */
export const LOCKED = process.env.E2E_DISPLAY === "host" && !!process.env.E2E_ALLOW_LOCKED;

/** Double-clicks `el`: a real pointer double click, or the DOM event on a locked screen. */
export async function doubleClick(el: ChainablePromiseElement) {
  const node = await el;
  // WebKitWebDriver does not scroll for pointer actions ("move target out of bounds" for a row below the fold of a
  // long tree, TASK-000093): bring it into view first.
  await browser.execute(
    (target: HTMLElement) => target.scrollIntoView({ block: "center" }),
    node as unknown as HTMLElement,
  );
  if (!LOCKED) {
    await node.doubleClick();
    return;
  }
  await browser.execute(
    (target: HTMLElement) => {
      target.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }),
      );
    },
    node as unknown as HTMLElement,
  );
}

/**
 * Opens the context menu of `el` (a focusable element whose menu Shift+F10 opens) with the keyboard, not a right
 * click: after a right-button pointer action WebKitWebDriver drops Shift from every key it types for the rest of the
 * session ("Added" arrives as "added", in any field — seen in T-TASK-g; neither `releaseActions` nor a left click
 * restores it), so a later `setValue` with capitals would type the wrong text.
 */
export async function openContextMenu(el: ChainablePromiseElement) {
  await browser.execute((target) => (target as unknown as HTMLElement).focus(), await el);
  await browser.keys(["Shift", "F10"]);
  await $("[role='menu']").waitForDisplayed({ timeout: 5_000 });
}

/**
 * Presses keys that close the current window (Ctrl+W in a secondary window): the window can be gone before the key
 * action ends, which WebKitWebDriver answers with "no such window" — that is the expected outcome here.
 */
export async function keysClosingWindow(keys: string[]) {
  try {
    await browser.keys(keys);
  } catch (e) {
    if (!/no such window/i.test(String(e))) throw e;
  }
}

/**
 * Drags the element's centre by (dx, dy) CSS pixels with an explicit pointer sequence moved in steps
 * (`dragAndDrop` is unreliable with WebKitWebDriver).
 */
export async function drag(selector: string, dx: number, dy = 0) {
  const el = await $(selector);
  const at = await el.getLocation();
  const size = await el.getSize();
  const x = Math.round(at.x + size.width / 2);
  const y = Math.round(at.y + size.height / 2);
  const steps = [0.25, 0.5, 0.75, 1].map((f) => ({
    type: "pointerMove",
    origin: "viewport" as const,
    x: x + Math.round(dx * f),
    y: y + Math.round(dy * f),
    duration: 50,
  }));
  await browser.performActions([
    {
      type: "pointer",
      id: "mouse",
      parameters: { pointerType: "mouse" },
      actions: [
        { type: "pointerMove", origin: "viewport", x, y },
        { type: "pointerDown", button: 0 },
        ...steps,
        { type: "pointerUp", button: 0 },
      ],
    },
  ]);
  await browser.releaseActions();
}

/**
 * The RGB colour at (x, y) of a PNG screenshot (base64, as WebDriver returns it): 8-bit RGB or RGBA, not interlaced.
 * Enough to tell what a frame paints, which no script can read.
 */
export async function pngPixel(
  base64: string,
  x: number,
  y: number,
): Promise<[number, number, number]> {
  const { inflateSync } = await import("node:zlib");
  const png = Buffer.from(base64, "base64");
  let width = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString("ascii", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      const [depth, colour, , , interlace] = [data[8], data[9], data[10], data[11], data[12]];
      if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0)
        throw new Error(
          `unsupported PNG (depth ${depth}, colour ${colour}, interlace ${interlace})`,
        );
      channels = colour === 6 ? 4 : 3;
    } else if (type === "IDAT") idat.push(data);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  let prev = Buffer.alloc(stride);
  let line = prev;
  for (let row = 0; row <= y; row++) {
    const start = row * (stride + 1);
    const filter = raw[start]!;
    line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels]! : 0;
      const b = prev[i]!;
      const c = i >= channels ? prev[i - channels]! : 0;
      const p = a + b - c;
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      const add = [0, a, b, (a + b) >> 1, paeth][filter];
      if (add === undefined) throw new Error(`bad PNG filter ${filter}`);
      line[i] = (line[i]! + add) & 0xff;
    }
    prev = line;
  }
  const i = x * channels;
  return [line[i]!, line[i + 1]!, line[i + 2]!];
}

/** Lists the Files tree of the project region `scope` again (F5 in the tree; there is no toolbar button, F14-10). */
export async function refreshFiles(scope: string) {
  const tree = await $(`${scope} [role='tree'][aria-label='Files']`);
  await browser.execute((el) => (el as unknown as HTMLElement).focus(), tree);
  await browser.keys("F5");
}

/**
 * Waits until the rows of the Files tree in `scope` stay where they are (the same rows at the same places on two reads
 * `quietMs` apart), before a pointer action is aimed at a row's measured place (TASK-000093). F5 lists the root first
 * and each expanded folder a moment later (a move likewise re-lists its folders), so a row inserted above the measured
 * one shifts it and the press lands on another row: WebDriver measures and acts in separate requests.
 */
export async function settledTree(scope: string, quietMs = 400) {
  const tree = `${scope} [role='tree'][aria-label='Files']`;
  let last = "";
  await browser.waitUntil(
    async () => {
      const now = await browser.execute(
        (sel: string) =>
          [...document.querySelectorAll(`${sel} [data-path]`)]
            .map(
              (e) => `${e.getAttribute("data-path")}@${Math.round(e.getBoundingClientRect().top)}`,
            )
            .join("|"),
        tree,
      );
      const same = now === last;
      last = now;
      return same;
    },
    { timeout: 10_000, interval: quietMs, timeoutMsg: "the Files tree kept changing" },
  );
}

/**
 * Waits for a success notice with `text` in the toast at the bottom right ("Saved.", "KODARE.md created.";
 * TASK-000085): Settings says a success there, a refusal as an alert next to the control (T-INV-55, D-229), so the
 * wait fails on a refusal. Read by the page itself: the notice counts down and goes, and an element handle to it can
 * go stale between WebDriver's find and its read.
 */
export async function expectSaved(text = "Saved.", timeout = 5_000) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (t: string) =>
          [...document.querySelectorAll(".notices .notice--success .notice__text")].some(
            (e) => e.textContent === t,
          ),
        text,
      ),
    { timeout, timeoutMsg: `no success notice "${text}" within ${timeout} ms` },
  );
}

/**
 * The text of the first element matching `selector` with the text of every shadow root below it: Markdown previews
 * (pull-request and Jira comments, descriptions) render into one, which WebDriver's element text leaves out. "" when
 * nothing matches.
 */
export function deepText(selector: string): Promise<string> {
  return browser.execute((sel: string) => {
    const el = document.querySelector(sel);
    if (!el) return "";
    let text = el.textContent ?? "";
    const walk = (node: Element | ShadowRoot) => {
      for (const e of Array.from(node.querySelectorAll("*")))
        if (e.shadowRoot) {
          text += ` ${e.shadowRoot.textContent ?? ""}`;
          walk(e.shadowRoot);
        }
    };
    walk(el);
    return text;
  }, selector);
}

/**
 * Clicks `el` itself (its `click()`), not the point where WebDriver measured it: the notice strip at the top pushes
 * the panels down (TASK-000085), so an item appearing or going there just before a click moves its target.
 */
export async function clickElement(el: ChainablePromiseElement) {
  await el.waitForExist({ timeout: 10_000 });
  await browser.execute((e) => (e as unknown as HTMLElement).click(), await el);
}

/**
 * Turns the optional left tab `label` (Tasks, Decisions, Activity, Jira, Changelog) on in project region `region`
 * through the tab row's ⌄ menu (TASK-000109: Jira, Activity and Changelog start off), then selects it.
 */
export async function showLeftTab(region: string, label: string) {
  // The tab's id ends with its name in lower case (left-tab-<project>-activity).
  const tab = $(region).$(`[id^='left-tab-'][id$='-${label.toLowerCase()}']`);
  if (!(await tab.isExisting())) {
    await $(region).$("button.panel__tabs-more").click();
    const items = await $$("[role='menu'][aria-label='Tabs'] [role='menuitemcheckbox']");
    let found = false;
    for (const item of items) {
      if (!(await item.getText()).replace("✓", "").trim().startsWith(label)) continue;
      found = true;
      if ((await item.getAttribute("aria-checked")) !== "true") await item.click();
      else await browser.keys(["Escape"]);
      break;
    }
    if (!found) throw new Error(`no "${label}" in the tab row's menu`);
    await tab.waitForExist({ timeout: 10_000, timeoutMsg: `the ${label} tab did not appear` });
  }
  // A tab that does not fit in the row is opened from the same menu.
  if ((await tab.getAttribute("class"))?.includes("panel__tab--out")) {
    await $(region).$("button.panel__tabs-more").click();
    await $("[role='menu'][aria-label='Tabs']").$(`button=Open ${label}`).click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    return;
  }
  await tab.click();
}
