// WebdriverIO configuration for Kodare end-to-end tests (tauri-driver + WebKitWebDriver).
//
// Display (D-156): by default the app runs on a private, invisible display — a nested `kwin_wayland --virtual`
// started once per run — so it never appears on, takes or loses the focus of the user's desktop, and a locked user
// session does not matter. `E2E_DISPLAY=host` runs it on the user's desktop instead (for watching or debugging).
//
// Isolation: the app runs with a temporary HOME and XDG directories and on a private D-Bus session bus,
// so tests never touch the user's real configuration, shell history or a running Kodare instance.
// The app is built into a dedicated cargo target dir so a normal `cargo build` (which produces a
// dev-server build) never replaces the binary under test.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import {
  E2E_APPLICATION,
  E2E_DECISION_CLI,
  E2E_PROJECTS,
  E2E_ROOT,
  E2E_TARGET_DIR,
  E2E_TMP,
} from "./paths";

const root = E2E_ROOT;
const tmp = E2E_TMP;
const targetDir = E2E_TARGET_DIR;
const application = E2E_APPLICATION;
const tauriDriverBin = process.env.TAURI_DRIVER ?? join(homedir(), ".cargo/bin/tauri-driver");
const PORT = 4444;

let tauriDriver: ChildProcess | undefined;

/** Where the app is shown: "virtual" (default, a nested headless KWin) or "host" (the user's desktop). */
const DISPLAY_MODE = process.env.E2E_DISPLAY ?? "virtual";
/** The nested compositor's process group (its watchdog shell is the leader), while it runs. */
let virtualDisplay: number | undefined;

/**
 * Everything the e2e binary is built from (relative to the repo root), for the E2E_SKIP_BUILD staleness check.
 * Entries that do not exist (e.g. build/) are skipped.
 */
const BUILD_INPUTS = [
  "src",
  "assets",
  "index.html",
  "vite.config.ts",
  "build",
  "src-tauri/src",
  "src-tauri/crates",
  "src-tauri/capabilities",
  "src-tauri/build.rs",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
];

/** Newest modification time of a file, or of any file below a directory; 0 when the path does not exist. */
function newestMtime(path: string): number {
  if (!existsSync(path)) return 0;
  const st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  return readdirSync(path).reduce((max, name) => Math.max(max, newestMtime(join(path, name))), 0);
}

/** WAYLAND_DISPLAY as an absolute path in the user's runtime folder, for an app given another XDG_RUNTIME_DIR. */
function waylandDisplay(): { WAYLAND_DISPLAY?: string } {
  const display = process.env.WAYLAND_DISPLAY;
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (!display || display.startsWith("/") || !runtime) return {};
  return { WAYLAND_DISPLAY: join(runtime, display) };
}

/**
 * Empties e2e/.tmp for the next spec. WebKit's helper processes (sandboxed, outside the driver's process group) may
 * still write the previous app's cache while they exit, so a plain removal can fail with ENOTEMPTY: the folder is
 * moved aside first (atomic) and removed from there, and a removal that still fails is left for the next run.
 */
function freshTmp() {
  const old = join(E2E_ROOT, "e2e/.tmp-old");
  rmSync(old, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  if (existsSync(tmp)) {
    mkdirSync(old, { recursive: true });
    renameSync(tmp, join(old, String(Date.now())));
    try {
      rmSync(old, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Still in use: removed at the next start.
    }
  }
}

/** Runs loginctl; null when it is not installed or fails (no systemd-logind, e.g. in a container). */
function loginctl(...args: string[]): string | null {
  const res = spawnSync("loginctl", args, { encoding: "utf8" });
  return res.error || res.status !== 0 ? null : res.stdout.trim();
}

/** This user's graphical login session: $XDG_SESSION_ID, else logind's display session, else one with a seat. */
function graphicalSession(): string | null {
  if (process.env.XDG_SESSION_ID) return process.env.XDG_SESSION_ID;
  const uid = String(userInfo().uid);
  const display = loginctl("show-user", uid, "-p", "Display", "--value");
  if (display) return display;
  const sessions = loginctl("list-sessions", "--no-legend") ?? "";
  for (const line of sessions.split("\n")) {
    const [id, sessionUid] = line.trim().split(/\s+/);
    if (!id || sessionUid !== uid) continue;
    const seat = loginctl("show-session", id, "-p", "Seat", "--value");
    if (seat && seat !== "-") return id;
  }
  return null;
}

/**
 * On the host desktop (E2E_DISPLAY=host), WebKitWebDriver pointer actions and screenshots hang while the screen is
 * locked, so a locked session would only show up as test timeouts. Fails fast instead; skipped without logind, and
 * overridable with E2E_ALLOW_LOCKED=1.
 */
function refuseLockedScreen() {
  if (process.env.E2E_ALLOW_LOCKED === "1") return;
  const session = graphicalSession();
  if (!session) return;
  if (loginctl("show-session", session, "-p", "LockedHint") === "LockedHint=yes")
    throw new Error(
      `the screen is locked (login session ${session}): unlock it before running E2E tests, ` +
        "or set E2E_ALLOW_LOCKED=1 to run anyway",
    );
}

/**
 * Starts a headless KWin (`kwin_wayland --virtual`, on its own D-Bus session) for this run and points this process's
 * environment — inherited by the workers, tauri-driver, WebKitWebDriver and the app — at its Wayland socket. DISPLAY
 * is removed and GDK_BACKEND forced to wayland, so nothing can fall back to the user's desktop. A watchdog shell leads
 * the compositor's process group and ends it when this process is gone (also after a SIGKILL).
 */
async function startVirtualDisplay() {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (!runtime) throw new Error("XDG_RUNTIME_DIR is not set: cannot start the virtual display");
  const probe = spawnSync("kwin_wayland", ["--version"], { encoding: "utf8" });
  if (probe.error)
    throw new Error(
      "kwin_wayland not found: the E2E tests run on a headless KWin (Fedora package kwin), " +
        "or set E2E_DISPLAY=host to run them on your desktop",
    );
  const socket = `wayland-kodare-e2e-${process.pid}`;
  const script = [
    'dbus-run-session -- kwin_wayland --virtual --socket "$1" --width 1600 --height 1000 \\',
    "  --no-lockscreen --no-global-shortcuts --no-kactivities &",
    "k=$!",
    'while kill -0 "$2" 2>/dev/null && kill -0 "$k" 2>/dev/null; do sleep 1; done',
    "kill -- -$$ 2>/dev/null",
  ].join("\n");
  const env = { ...process.env };
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
  const log = openSync(join(root, "e2e/.kwin.log"), "w");
  const kwin = spawn("sh", ["-c", script, "kodare-e2e-display", socket, String(process.pid)], {
    stdio: ["ignore", log, log],
    detached: true,
    env,
  });
  closeSync(log);
  kwin.unref();
  virtualDisplay = kwin.pid;
  process.once("exit", stopVirtualDisplay);
  let exited = false;
  kwin.once("exit", () => (exited = true));
  const deadline = Date.now() + 15_000;
  while (!existsSync(join(runtime, socket))) {
    if (exited)
      throw new Error(
        "the virtual display (kwin_wayland) exited during startup: see e2e/.kwin.log",
      );
    if (Date.now() > deadline)
      throw new Error(
        "the virtual display (kwin_wayland) did not start within 15 s: see e2e/.kwin.log",
      );
    await new Promise((r) => setTimeout(r, 100));
  }
  process.env.WAYLAND_DISPLAY = socket;
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_SOCKET;
  process.env.GDK_BACKEND = "wayland";
}

/** Ends the headless KWin and everything in its process group (synchronous: also runs from the exit handler). */
function stopVirtualDisplay() {
  if (virtualDisplay === undefined) return;
  try {
    process.kill(-virtualDisplay, "SIGTERM");
  } catch {
    // Already gone.
  }
  virtualDisplay = undefined;
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((done) => {
    const sock = connect(port, "127.0.0.1");
    sock.once("connect", () => (sock.destroy(), done(true)));
    sock.once("error", () => done(false));
  });
}

export const config: WebdriverIO.Config = {
  runner: "local",
  host: "127.0.0.1",
  port: PORT,
  specs: ["./specs/**/*.e2e.ts"],
  maxInstances: 1,
  capabilities: [
    {
      // @ts-expect-error tauri-specific capability understood by tauri-driver
      "tauri:options": { application, args: E2E_PROJECTS.slice(0, 2) },
    },
  ],
  logLevel: "warn",
  reporters: ["spec"],
  framework: "mocha",
  // `bail`: specs run their tests in order on shared app state; stop at the first failure.
  mochaOpts: { ui: "bdd", timeout: 60_000, bail: true },

  // wdio logs an error thrown here and still runs the specs (against whatever binary exists), so every refusal ends
  // the process instead (seen when the lock check fired: the specs ran against a stale build).
  async onPrepare() {
    try {
      prepare();
      if (DISPLAY_MODE === "virtual") await startVirtualDisplay();
    } catch (e) {
      console.error(`e2e: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    }
  },

  onComplete() {
    stopVirtualDisplay();
  },

  async beforeSession() {
    if (await portOpen(PORT))
      throw new Error(`port ${PORT} is already in use (stale tauri-driver?)`);
    freshTmp();
    for (const d of ["home", "config", "data", "cache", "state"])
      mkdirSync(join(tmp, d), { recursive: true });
    mkdirSync(join(tmp, "run"), { recursive: true, mode: 0o700 });
    for (const p of E2E_PROJECTS) mkdirSync(p, { recursive: true });
    // alpha and beta have an AI workspace (`workspace/`), so opening them creates their worklog; gamma has none until
    // a spec gives it one: opening a project never creates the AI workspace (AC-M5-04, D-118).
    for (const p of E2E_PROJECTS.slice(0, 2)) mkdirSync(join(p, "workspace"), { recursive: true });
    // Never start or download Claude Code in tests (REQ-TERM-17/-18): the upper terminal is a plain shell here, and
    // `claude.path` names a program that does not exist, so the Agents source never runs the real CLI (M10 specs
    // point it at a fake).
    mkdirSync(join(tmp, "config/kodare"), { recursive: true });
    writeFileSync(
      join(tmp, "config/kodare/settings.json"),
      JSON.stringify({
        claude: { autoStart: false, autoInstall: false, path: join(tmp, "no-claude") },
      }),
    );

    tauriDriver = spawn("dbus-run-session", ["--", tauriDriverBin, "--port", String(PORT)], {
      stdio: [null, process.stdout, process.stderr],
      detached: true, // own process group, so afterSession can stop the bus, driver and app together
      env: {
        ...process.env,
        HOME: join(tmp, "home"),
        XDG_CONFIG_HOME: join(tmp, "config"),
        XDG_DATA_HOME: join(tmp, "data"),
        XDG_CACHE_HOME: join(tmp, "cache"),
        XDG_STATE_HOME: join(tmp, "state"),
        // Own runtime folder, so the save backups (fs/backup.rs) start empty and stay out of the user's; the display
        // is still reached, by its absolute socket path.
        XDG_RUNTIME_DIR: join(tmp, "run"),
        ...waylandDisplay(),
        // Own single-instance name, so the app under test never hands over to an open `tauri dev` (F-T-M1-08-05).
        KODARE_DBUS_ID: "se.kodare.e2e",
      },
    });
    // A worker ended without afterSession (Ctrl+C) would leave the driver holding the port for the next run.
    const group = tauriDriver.pid;
    process.once("exit", () => {
      try {
        if (group) process.kill(-group, "SIGTERM");
      } catch {
        // Already stopped by afterSession.
      }
    });
    let exited = false;
    tauriDriver.once("exit", () => (exited = true));
    const deadline = Date.now() + 10_000;
    while (!(await portOpen(PORT))) {
      if (exited) throw new Error("tauri-driver exited during startup");
      if (Date.now() > deadline)
        throw new Error("tauri-driver did not start listening within 10 s");
      await new Promise((r) => setTimeout(r, 100));
    }
  },

  // The app opens alpha, then shows beta (the last argument). A spec's first `.project:not([hidden])` lookup made
  // before that switch finds alpha's element, which the switch then hides ("did not become interactable", seen in m10
  // and m13 under load): every spec starts once beta is shown.
  async before() {
    await $(".project[aria-label='beta']:not([hidden])").waitForExist({ timeout: 15_000 });
  },

  async afterSession() {
    const pid = tauriDriver?.pid;
    if (!pid) return;
    process.kill(-pid, "SIGTERM");
    // Wait (up to 5 s) until the bus, driver and app are gone, so the next spec starts on a clean folder and port.
    const alive = () => {
      try {
        process.kill(-pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
    if (alive()) process.kill(-pid, "SIGKILL");
  },
};

/**
 * Checks the display mode (and, on the host desktop, refuses a locked screen), then builds the app under test (or
 * checks the skipped build is current).
 */
function prepare() {
  if (DISPLAY_MODE !== "virtual" && DISPLAY_MODE !== "host")
    throw new Error(`E2E_DISPLAY must be "virtual" (default) or "host", not "${DISPLAY_MODE}"`);
  // The virtual display has no lock screen: the user's session may be locked meanwhile.
  if (DISPLAY_MODE === "host") refuseLockedScreen();

  if (process.env.E2E_SKIP_BUILD) {
    // Local shortcut only: refuse to test a binary older than its sources.
    // The decision CLI is built from the core and its own crate only (cargo leaves it alone otherwise).
    const inputs: [string, string[]][] = [
      [application, BUILD_INPUTS],
      [E2E_DECISION_CLI, ["src-tauri/crates"]],
    ];
    for (const [binary, from] of inputs) {
      if (!existsSync(binary)) throw new Error(`E2E_SKIP_BUILD set but ${binary} is missing`);
      const built = statSync(binary).mtimeMs;
      const stale = from.filter((p) => newestMtime(join(root, p)) > built);
      if (stale.length > 0)
        throw new Error(
          `E2E_SKIP_BUILD set but ${binary} is older than ${stale.join(", ")} — rebuild (unset E2E_SKIP_BUILD)`,
        );
    }
    return;
  }
  const res = spawnSync("npm", ["run", "tauri", "build", "--", "--debug", "--no-bundle"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, CARGO_TARGET_DIR: targetDir },
  });
  if (res.status !== 0) throw new Error("debug build for e2e failed");
  // The decision CLI Claude Code runs (T-M7-07): the same sources, into the same target dir.
  const cli = spawnSync("cargo", ["build", "-p", "kodare-decision"], {
    cwd: join(root, "src-tauri"),
    stdio: "inherit",
    env: { ...process.env, CARGO_TARGET_DIR: targetDir },
  });
  if (cli.status !== 0) throw new Error("debug build of kodare-decision for e2e failed");
}
