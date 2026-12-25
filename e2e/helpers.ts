// Helpers the specs share.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { E2E_APPLICATION, E2E_BIN, E2E_SERVICE, E2E_TMP } from "./paths";

declare global {
  interface Window {
    __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
  }
}

/** Kodare started anew with these folders; without any it opens those it had. */
export const openKodare = (...folders: string[]) =>
  browser.reloadSession({
    "tauri:options": { application: E2E_APPLICATION, args: folders },
  } as WebdriverIO.Capabilities);

/** One key at a time: WebKitWebDriver drops keys from longer sequences. */
export async function typeKeys(text: string) {
  for (const ch of text) await browser.keys([ch]);
}

const BETA = "[aria-label='beta']";
/** Of the Files tree. */
export const row = (path: string, project = BETA) =>
  $(`${project} [role='tree'][aria-label='Files'] [data-path='${path}']`);
/** Of a document in the panel. */
export const tab = (id: string, project = BETA) =>
  $(`${project} [role='tab'][data-doc-id='${id}']`);
/** The text of an editor. */
export const contents = (title: string, project = BETA) =>
  $(`${project} .cm-content[aria-label='Contents of ${title}']`);

/** Its folders are made. */
export function writeIn(root: string, rel: string, content: string | Buffer = "") {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** A program that Kodare finds before the user's own; without a script it ends at once. */
export function standIn(program: string, script = "#!/bin/sh\nexit 0\n") {
  writeFileSync(join(E2E_BIN, program), script);
  chmodSync(join(E2E_BIN, program), 0o755);
}

/** As Kodare's terminals give it to its commands, with the app's own folders. */
export function cliEnv(aiws: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: join(E2E_TMP, "home"),
    XDG_CONFIG_HOME: join(E2E_TMP, "config"),
    XDG_DATA_HOME: join(E2E_TMP, "data"),
    XDG_STATE_HOME: join(E2E_TMP, "state"),
    KODARE_AIWS: aiws,
  };
  delete env.DBUS_SESSION_BUS_ADDRESS;
  return env;
}

/** The environment a process was started with: a second Kodare finds the first one's bus and folders in it. */
export const environOf = (pid: number): Record<string, string> =>
  Object.fromEntries(
    readFileSync(`/proc/${pid}/environ`, "utf8")
      .split("\0")
      .filter((v) => v.includes("="))
      .map((v) => [v.slice(0, v.indexOf("=")), v.slice(v.indexOf("=") + 1)]),
  );

/** One pixel. */
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * Of this build, started with this shard's folders. The other shards run the same program: never
 * look for it, or end it, by its path alone (`pkill -f`).
 */
export const appPids = () => ownPids((pid) => readlinkSync(`/proc/${pid}/exe`) === E2E_APPLICATION);

/** The terminals' service of this shard. */
export const servicePids = () => ownPids((pid) => readlinkSync(`/proc/${pid}/exe`) === E2E_SERVICE);

/** `command`: its words, one space apart, typed into a terminal of the app. */
export const waitForJob = (command: string) =>
  browser.waitUntil(
    () =>
      ownPids(
        (pid) =>
          readFileSync(`/proc/${pid}/cmdline`, "utf8") === `${command.replaceAll(" ", "\0")}\0`,
      ).length > 0,
    { timeout: 5_000, interval: 50, timeoutMsg: `${command} did not start` },
  );

/** Started with this shard's folders. */
function ownPids(wanted: (pid: string) => boolean): number[] {
  const own = `XDG_CONFIG_HOME=${join(E2E_TMP, "config")}`;
  return readdirSync("/proc")
    .filter((entry) => /^\d+$/.test(entry))
    .filter((pid) => {
      try {
        return (
          wanted(pid) && readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes(own)
        );
      } catch {
        return false; // gone meanwhile, or another user's process
      }
    })
    .map(Number);
}

export function killApp(signal: NodeJS.Signals) {
  for (const pid of appPids())
    try {
      process.kill(pid, signal);
    } catch {
      // Gone meanwhile.
    }
}

/**
 * Kodare closes in order, its terminals with it. A new WebDriver session only kills it: terminals in the service go on
 * then.
 */
export async function closeApp() {
  killApp("SIGTERM");
  await browser.waitUntil(() => appPids().length + servicePids().length === 0, {
    timeout: 15_000,
    timeoutMsg: "Kodare or its terminals' service did not end",
  });
}

/** WebKit's web processes below this app's own, found by the parents: they run in a sandbox. */
export function webPids(): number[] {
  const own = appPids();
  const parents = new Map<number, number>();
  const web: number[] = [];
  for (const entry of readdirSync("/proc").filter((e) => /^\d+$/.test(e)))
    try {
      const status = readFileSync(`/proc/${entry}/status`, "utf8");
      parents.set(Number(entry), Number(/^PPid:\s*(\d+)/m.exec(status)?.[1]));
      // The kernel keeps 15 characters.
      if (/^Name:\s*WebKitWebProces/m.test(status)) web.push(Number(entry));
    } catch {
      // Gone meanwhile.
    }
  return web.filter((pid) => {
    let at: number | undefined = pid;
    while (at && !own.includes(at)) at = parents.get(at);
    return !!at;
  });
}

/**
 * A run on a locked host screen (`E2E_DISPLAY=host E2E_ALLOW_LOCKED=1`): WebDriver's pointer
 * actions and screenshots hang there, so checks that need them are skipped.
 */
export const LOCKED = process.env.E2E_DISPLAY === "host" && !!process.env.E2E_ALLOW_LOCKED;

/** A real pointer double click, or the DOM event on a locked screen. */
export async function doubleClick(el: ChainablePromiseElement) {
  const node = await el;
  // WebKitWebDriver does not scroll for pointer actions ("move target out of bounds").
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
 * With Shift+F10, not a right click: after one, WebKitWebDriver drops Shift from every key it types
 * for the rest of the session ("Added" arrives as "added"), and nothing restores it.
 */
export async function openContextMenu(el: ChainablePromiseElement) {
  await browser.execute((target) => (target as unknown as HTMLElement).focus(), await el);
  await browser.keys(["Shift", "F10"]);
  await $("[role='menu']").waitForDisplayed({ timeout: 5_000 });
}

/** Waits until Kodare has that many windows. */
export const windows = (count: number, otherwise = `there are not ${count} windows`) =>
  browser.waitUntil(async () => (await browser.getWindowHandles()).length === count, {
    timeout: 15_000,
    timeoutMsg: otherwise,
  });

/** The handle of the window that opens beside `main`. */
export async function secondWindow(main: string, otherwise: string): Promise<string> {
  await windows(2, otherwise);
  return (await browser.getWindowHandles()).find((h) => h !== main)!;
}

/** The window can be gone before the key action ends: "no such window" is the expected answer. */
export async function keysClosingWindow(keys: string[]) {
  try {
    await browser.keys(keys);
  } catch (e) {
    if (!/no such window/i.test(String(e))) throw e;
  }
}

/**
 * The window manager closes the app's window with this title, as its × does. Only on the hidden KWin
 * (not E2E_DISPLAY=host, x11 or gnome), over its private bus.
 */
export function closeAsTheUserDoes(title: string) {
  const bus = readFileSync(
    join(process.env.XDG_RUNTIME_DIR!, `${process.env.WAYLAND_DISPLAY}.bus`),
    "utf8",
  );
  if (!bus.startsWith("unix:path=/tmp/")) throw new Error("not a private bus");
  const script = join(E2E_TMP, "close-window.js");
  writeFileSync(
    script,
    `workspace.windowList().filter((w) => w.caption === ${JSON.stringify(title)}).forEach((w) => w.closeWindow());`,
  );
  const call = (path: string, method: string, ...args: string[]) =>
    execFileSync(
      "gdbus",
      [
        "call",
        "--session",
        "--dest",
        "org.kde.KWin",
        "--object-path",
        path,
        "--method",
        method,
      ].concat(args),
      { env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: bus }, encoding: "utf8", timeout: 10_000 },
    );
  const id = /-?\d+/.exec(
    call("/Scripting", "org.kde.kwin.Scripting.loadScript", script, `close-${Date.now()}`),
  )?.[0];
  call(`/Scripting/Script${id}`, "org.kde.kwin.Script.run");
}

/** By CSS pixels, in steps: `dragAndDrop` is unreliable with WebKitWebDriver. */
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

/** F5 in the tree of the project region `scope`. */
export async function refreshFiles(scope: string) {
  const tree = await $(`${scope} [role='tree'][aria-label='Files']`);
  await browser.execute((el) => (el as unknown as HTMLElement).focus(), tree);
  await browser.keys("F5");
}

/**
 * Not at the point WebDriver measured: a notice coming or going at the top moves the panels just
 * before the click.
 */
export async function clickElement(el: ChainablePromiseElement) {
  await el.waitForExist({ timeout: 10_000 });
  await browser.execute((e) => (e as unknown as HTMLElement).click(), await el);
}

/**
 * Turns the optional tab (Tasks, Decisions, Jira) on through the tab row's ⌄ menu, then selects it.
 */
export async function showLeftTab(region: string, label: string) {
  const tab = $(region).$(
    `.//*[starts-with(@id, 'left-tab-')][.//span[@class='panel__tab-label'][.='${label}']]`,
  );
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
  await tab.click();
}

/** A global setting, as a person or another program would write it. */
export function setGlobal(section: string, key: string, value: unknown) {
  const settingsFile = join(E2E_TMP, "config/kodare/settings.json");
  const settings = existsSync(settingsFile)
    ? (JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown>)
    : {};
  const own = (settings[section] ?? {}) as Record<string, unknown>;
  writeFileSync(settingsFile, JSON.stringify({ ...settings, [section]: { ...own, [key]: value } }));
}

/** A picture of the current window, in `$E2E_SHOTS` when it is set. */
export async function shot(name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await browser.saveScreenshot(join(dir, `${name}.png`));
}
