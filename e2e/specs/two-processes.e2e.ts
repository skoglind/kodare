// One project (beta) open in two Kodare processes, each with its own configuration folder, runtime
// folder and D-Bus name: the lock `.kodare/lock` lets one of them write in the AI workspace.
// WebDriver drives one window, so the spec starts the first process itself and reads it from its
// files and log.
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
import { clickElement, openKodare } from "../helpers";
import { AIWS_DIR, E2E_APPLICATION, E2E_BIN, E2E_PROJECTS, E2E_TMP } from "../paths";
import { removeRuntimeDir } from "../runtimeDir";

const [ALPHA, BETA] = [E2E_PROJECTS[0]!, E2E_PROJECTS[1]!];
const B = "[aria-label='beta']";
const AIWS = join(BETA, AIWS_DIR);
const LOCK = join(AIWS, "lock");
/** With its log (stdout and stderr). */
const FIRST = join(E2E_TMP, "first");
const FIRST_LOG = join(FIRST, "kodare.log");
/** In the user's own (WebKit's socket paths must be short); removed afterwards. */
const FIRST_RUNTIME = join(
  process.env.XDG_RUNTIME_DIR ?? "/tmp",
  `kodare-e2e-first-${process.pid}`,
);

let first: ChildProcess | undefined;

/** The Kodare process that wrote the lock file last; null when there is none. */
function holderPid(): number | null {
  if (!existsSync(LOCK)) return null;
  try {
    const pid = (JSON.parse(readFileSync(LOCK, "utf8")) as { pid?: unknown }).pid;
    return typeof pid === "number" ? pid : null;
  } catch {
    return null;
  }
}

/** Of this build. */
function isKodare(pid: number): boolean {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[0] === E2E_APPLICATION;
  } catch {
    return false;
  }
}

/** Relative path → text, but the project's own state, which every Kodare that shows it writes. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name !== "project.json") out[relative(dir, p)] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

const firstLog = () => (existsSync(FIRST_LOG) ? readFileSync(FIRST_LOG, "utf8") : "");

/** Its own HOME, XDG folders, runtime folder, D-Bus session and name. */
function startFirst() {
  for (const d of ["home", "config/kodare", "data", "cache", "state"])
    mkdirSync(join(FIRST, d), { recursive: true });
  // No Claude Code, and beta known, so no terminal gate.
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
      // By its absolute socket path: the runtime folder is another one.
      ...(display && !display.startsWith("/") && process.env.XDG_RUNTIME_DIR
        ? { WAYLAND_DISPLAY: join(process.env.XDG_RUNTIME_DIR, display) }
        : {}),
      KODARE_DBUS_ID: "app.kodare.e2e.first",
    },
  });
  closeSync(log);
}

/** SIGTERM is the session-end close. Waits until it is gone. */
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

describe("Two Kodare processes on one AI workspace", () => {
  after(async () => {
    if (first?.pid !== undefined)
      try {
        process.kill(-first.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    removeRuntimeDir(FIRST_RUNTIME);
  });

  it("the second names the first and writes nothing there; after the first closes, Check again clears it", async () => {
    // The app under WebDriver lets go of beta.
    await browser.deleteSession();
    // Set up, so it is given a worklog.
    mkdirSync(join(AIWS, "tasks"), { recursive: true });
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

    await openKodare(ALPHA, BETA);
    await $(".project[aria-label='beta']:not([hidden])").waitForExist({ timeout: 15_000 });
    // Not by the pointer: the notices of the start still move what is below them.
    await clickElement($(`.tab__label[title='${BETA}']`));
    await clickElement($(`${B} [role='tablist'][aria-label='Right panel']`).$("button=Settings"));
    const section = $(`${B} .settings section[aria-labelledby='settings-ai-workspace']`);
    await section.waitForDisplayed({ timeout: 10_000 });
    await expect(section).toHaveText(
      expect.stringContaining(
        `In use by this project, open in another Kodare window (process ${firstPid})`,
      ),
      { wait: 10_000 },
    );
    await expect(section.$("button=Check again")).toExist();
    // The worklog and the lock record are the first's.
    await browser.pause(2_000);
    expect(snapshot(AIWS)).toEqual(before);
    expect(holderPid()).toBe(firstPid);

    // The note goes and the second holds the lock.
    await stopFirst(firstPid);
    await clickElement(section.$("button=Check again"));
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
