// Two Kodare processes on one AI workspace (TASK-000066, T-INV-75c; H9, AIWS-W, T-M5-08): the same project (beta) open
// in two Kodare processes, each with its own configuration folder, runtime folder and D-Bus name — as a second
// Kodare started by another user setup would be. The AI workspace's lock (`<aiws>/.kodare/lock`, flock) lets one of
// them write there. WebDriver drives one window, so the first process is started by the spec itself (on the same
// hidden display) and is read from the files it writes and its log; the second is the app under WebDriver, which:
// - names the first in Settings › AI workspace ("In use by this project, open in another Kodare window (process N)")
//   and writes nothing into the AI workspace (no worklog, no lock record of its own);
// - after the first has closed, Check again clears the note and the second takes the lock.
import { spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, relative } from "node:path";
import { E2E_APPLICATION, E2E_BIN, E2E_PROJECTS, E2E_TMP } from "../paths";

const [ALPHA, BETA] = [E2E_PROJECTS[0]!, E2E_PROJECTS[1]!];
const B = "[aria-label='beta']";
const AIWS = join(BETA, "workspace");
const LOCK = join(AIWS, ".kodare/lock");
/** The first process's own folders and its log (stdout and stderr). */
const FIRST = join(E2E_TMP, "first");
const FIRST_LOG = join(FIRST, "kodare.log");
/** Its runtime folder: in the user's (short: WebKit's socket paths must fit), removed afterwards. */
const FIRST_RUNTIME = join(
  process.env.XDG_RUNTIME_DIR ?? "/tmp",
  `kodare-e2e-first-${process.pid}`,
);

let first: ChildProcess | undefined;

/** The lock file's holder record: the pid of the Kodare process that wrote it last; null when there is none. */
function holderPid(): number | null {
  if (!existsSync(LOCK)) return null;
  try {
    const pid = (JSON.parse(readFileSync(LOCK, "utf8")) as { pid?: unknown }).pid;
    return typeof pid === "number" ? pid : null;
  } catch {
    return null;
  }
}

/** Whether `pid` is a running Kodare of this build. */
function isKodare(pid: number): boolean {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[0] === E2E_APPLICATION;
  } catch {
    return false;
  }
}

/** Every file below `dir` with its contents (relative path → text). */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

const firstLog = () => (existsSync(FIRST_LOG) ? readFileSync(FIRST_LOG, "utf8") : "");

/** Starts the first Kodare with beta: its own HOME, XDG folders, runtime folder, D-Bus session and name. */
function startFirst() {
  for (const d of ["home", "config/kodare", "data", "cache", "state"])
    mkdirSync(join(FIRST, d), { recursive: true });
  // The same settings as the app under test (no Claude Code, the dark theme) and beta known (no terminal gate).
  for (const f of ["settings.json", "known-folders.json"])
    copyFileSync(join(E2E_TMP, "config/kodare", f), join(FIRST, "config/kodare", f));
  rmSync(FIRST_RUNTIME, { recursive: true, force: true });
  mkdirSync(FIRST_RUNTIME, { recursive: true, mode: 0o700 });
  const display = process.env.WAYLAND_DISPLAY;
  const log = openSync(FIRST_LOG, "w");
  first = spawn("dbus-run-session", ["--", E2E_APPLICATION, BETA], {
    detached: true, // own process group: ended with the bus
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      PATH: [E2E_BIN, process.env.PATH].filter(Boolean).join(":"),
      HOME: join(FIRST, "home"),
      XDG_CONFIG_HOME: join(FIRST, "config"),
      XDG_DATA_HOME: join(FIRST, "data"),
      XDG_CACHE_HOME: join(FIRST, "cache"),
      XDG_STATE_HOME: join(FIRST, "state"),
      XDG_RUNTIME_DIR: FIRST_RUNTIME,
      // The hidden display, by its absolute socket path (the runtime folder is another one).
      ...(display && !display.startsWith("/") && process.env.XDG_RUNTIME_DIR
        ? { WAYLAND_DISPLAY: join(process.env.XDG_RUNTIME_DIR, display) }
        : {}),
      KODARE_DBUS_ID: "app.kodare.e2e.first",
    },
  });
  closeSync(log);
}

/** Ends the first Kodare (SIGTERM: its session-end close, D-141) and its bus; waits until it is gone. */
async function stopFirst(pid: number | null) {
  const group = first?.pid;
  if (group === undefined) return;
  try {
    process.kill(-group, "SIGTERM");
  } catch {
    // Already gone.
  }
  await browser.waitUntil(() => pid === null || !isKodare(pid), {
    timeout: 15_000,
    timeoutMsg: `the first Kodare (process ${pid}) did not end:\n${firstLog()}`,
  });
  first = undefined;
}

describe("Two Kodare processes on one AI workspace (TASK-000066, H9)", () => {
  after(async () => {
    if (first?.pid !== undefined)
      try {
        process.kill(-first.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    rmSync(FIRST_RUNTIME, { recursive: true, force: true });
  });

  it("the second names the first and writes nothing there; after the first closes, Check again clears it", async () => {
    // The app under WebDriver lets go of beta: the first process opens it and takes the AI workspace's lock.
    await browser.deleteSession();
    startFirst();
    let firstPid: number | null = null;
    await browser.waitUntil(
      () => {
        const pid = holderPid();
        if (pid !== null && isKodare(pid)) firstPid = pid;
        return firstPid !== null && existsSync(join(AIWS, "worklog/worklog.md"));
      },
      {
        timeout: 30_000,
        timeoutMsg: `the first Kodare did not take beta's AI workspace:\n${firstLog()}`,
      },
    );
    const before = snapshot(AIWS);

    // The second: the app under WebDriver, with alpha and beta.
    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [ALPHA, BETA] },
    } as WebdriverIO.Capabilities);
    await $(".project[aria-label='beta']:not([hidden])").waitForExist({ timeout: 15_000 });
    await $(`.tab__label[title='${BETA}']`).click();
    await $(`${B} [role='tablist'][aria-label='Right panel']`).$("button=Settings").click();
    const section = $(`${B} .settings section[aria-labelledby='settings-ai-workspace']`);
    await section.waitForDisplayed({ timeout: 10_000 });
    await expect(section).toHaveText(
      expect.stringContaining(
        `In use by this project, open in another Kodare window (process ${firstPid})`,
      ),
      { wait: 10_000 },
    );
    await expect(section.$("button=Check again")).toExist();
    // Nothing of the second's in the AI workspace: the worklog and the lock record are the first's.
    await browser.pause(2_000);
    expect(snapshot(AIWS)).toEqual(before);
    expect(holderPid()).toBe(firstPid);

    // The first closes; Check again in the second: the note goes and the second holds the lock.
    await stopFirst(firstPid);
    await section.$("button=Check again").click();
    await expect(section).not.toHaveText(expect.stringContaining("In use by"), { wait: 10_000 });
    await browser.waitUntil(
      () => {
        const pid = holderPid();
        return pid !== null && pid !== firstPid && isKodare(pid);
      },
      { timeout: 10_000, timeoutMsg: "the second Kodare did not take the lock after Check again" },
    );
  });
});
