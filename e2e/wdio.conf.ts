// WebdriverIO configuration for Kodare end-to-end tests (tauri-driver + WebKitWebDriver).
//
// Display (D-156): by default the app runs on a private, invisible display — a nested `kwin_wayland --virtual`
// started once per run — so it never appears on, takes or loses the focus of the user's desktop, and a locked user
// session does not matter. `E2E_DISPLAY=host` runs it on the user's desktop instead (for watching or debugging).
// Two more hidden displays cover the desktops Kodare is not developed on (T-INV-72, STAB-23): `E2E_DISPLAY=gnome` runs
// it on a headless GNOME Shell (Wayland; package gnome-shell), `E2E_DISPLAY=x11` as an X11 client of the headless
// KWin's own Xwayland (GDK_BACKEND=x11; package xorg-x11-server-Xwayland). `E2E_PORT` moves tauri-driver's ports
// (default 4444, and the next one for WebKitWebDriver), so a second run can go beside another.
//
// Isolation: the app runs with a temporary HOME and XDG directories and on a private D-Bus session bus,
// so tests never touch the user's real configuration, shell history or a running Kodare instance.
// The app is built into a dedicated cargo target dir so a normal `cargo build` (which produces a
// dev-server build) never replaces the binary under test.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import {
  E2E_APP_OUTPUT,
  E2E_APPLICATION,
  E2E_BIN,
  E2E_DECISION_CLI,
  E2E_JIRA_BASE,
  E2E_JIRA_TOKEN,
  E2E_PROJECTS,
  E2E_ROOT,
  E2E_TARGET_DIR,
  E2E_TASK_CLI,
  E2E_TMP,
  isJiraSpec,
} from "./paths";

const root = E2E_ROOT;
const tmp = E2E_TMP;
const targetDir = E2E_TARGET_DIR;
const application = E2E_APPLICATION;
const tauriDriverBin = process.env.TAURI_DRIVER ?? join(homedir(), ".cargo/bin/tauri-driver");
const PORT = Number(process.env.E2E_PORT ?? 4444);

let tauriDriver: ChildProcess | undefined;

/**
 * The app's runtime folder (its XDG_RUNTIME_DIR), kept short and out of the worktree (TASK-000055): WebKit's sandbox
 * puts its D-Bus proxy socket at `<folder>/webkitgtk/a11y-proxy-XXXXXX`, and a socket path must fit in 107 bytes, so a
 * run from a deep worktree (e2e/.tmp/run there) would leave the sandbox off. `<tmp>/run` links here, so the specs'
 * paths (`E2E_TMP/run/...`) still lead to it. One per port, as two runs side by side need two ports anyway.
 */
const RUNTIME = process.env.XDG_RUNTIME_DIR
  ? join(process.env.XDG_RUNTIME_DIR, `kodare-e2e-${PORT}`)
  : join(tmpdir(), `kodare-e2e-${userInfo().uid}-${PORT}`);

// Run from a Kodare terminal, the suite inherits that Kodare's project variables (`KODARE_PROJECT`, `KODARE_AIWS`, the
// CLI paths, the PTY id): `kodare-decision` / `kodare-task` in the specs would then write to the real project's
// workspace (`KODARE_PROJECT` wins over a spec's `KODARE_AIWS`: m7 once created a test decision there). The launcher
// and every worker load this file, so the app, the driver and the CLIs never see them.
for (const key of Object.keys(process.env)) if (key.startsWith("KODARE_")) delete process.env[key];
// Likewise the desktop's activation token of the program that started the suite (TASK-000056): the app under test
// would raise its window with a token that is not its own (and spent).
delete process.env.XDG_ACTIVATION_TOKEN;
delete process.env.DESKTOP_STARTUP_ID;

/**
 * Where the app is shown: "virtual" (default, a nested headless KWin), "gnome" (a headless GNOME Shell), "x11" (X11
 * through the headless KWin's Xwayland) or "host" (the user's desktop).
 */
const DISPLAY_MODE = process.env.E2E_DISPLAY ?? "virtual";
const HIDDEN_DISPLAYS = ["virtual", "gnome", "x11"];
/** The nested compositor's process group (its watchdog shell is the leader), while it runs. */
let virtualDisplay: number | undefined;
/** Its Wayland socket: GNOME Shell leaves it (and its lock) behind when it is ended, so the run removes them. */
let virtualSocket: string | undefined;
/**
 * GNOME Shell's own runtime folder (TASK-000056): its session starts services that mount FUSE file systems there
 * (gvfsd-fuse, the document portal) and keep sockets and state (dconf, pulse), which must never land on the user's.
 */
let gnomeRuntime: string | undefined;

/**
 * Readies the headless GNOME Shell for the tests, through its Eval (the shell runs with --unsafe-mode for it): a
 * headless GNOME Shell has no input device, so its seat offers no keyboard and no window ever gets the keyboard focus
 * (`document.hasFocus()` false, TASK-000056); it shows a modal welcome dialog over the overview at its first start,
 * which keeps the focus from any window too. Adds a virtual keyboard and pointer, closes the dialog (or keeps it from
 * opening) and leaves the overview.
 */
const GNOME_READY = `(async () => {
  const Main = await import("resource:///org/gnome/shell/ui/main.js");
  const { default: Clutter } = await import("gi://Clutter");
  global.settings.set_string("welcome-dialog-last-shown-version", "999");
  if (Main.layoutManager._startingUp)
    await new Promise((done) => {
      const id = Main.layoutManager.connect("startup-complete", () => {
        Main.layoutManager.disconnect(id);
        done();
      });
    });
  Main.welcomeDialog?.close();
  Main.overview.hide();
  const seat = global.stage.context.get_backend().get_default_seat();
  globalThis.kodareE2eInput ??= [Clutter.InputDeviceType.KEYBOARD_DEVICE, Clutter.InputDeviceType.POINTER_DEVICE]
    .map((type) => seat.create_virtual_device(type));
  return "ready";
})()`;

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
 * Empties a folder of the previous spec (e2e/.tmp, the runtime folder). WebKit's helper processes (sandboxed, outside
 * the driver's process group) may still write the previous app's cache while they exit, so a plain removal can fail
 * with ENOTEMPTY: the folder is moved aside first (atomic) and removed from there, and a removal that still fails is
 * left for the next run.
 */
function clearAside(dir: string) {
  // Beside it (a rename cannot cross file systems; E2E_TMP_DIR may be on another one). Default: e2e/.tmp-old.
  const old = `${dir}-old`;
  rmSync(old, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  if (existsSync(dir)) {
    mkdirSync(old, { recursive: true });
    renameSync(dir, join(old, String(Date.now())));
    try {
      rmSync(old, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Still in use: removed at the next start.
    }
  }
}

function freshTmp() {
  clearAside(tmp);
}

/** A new, empty runtime folder for the next spec (0700, as a session's is), and the `<tmp>/run` link to it. */
function freshRuntime() {
  clearAside(RUNTIME);
  mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
  symlinkSync(RUNTIME, join(tmp, "run"));
}

/**
 * Marks folders as opened before (T-INV-11, SEC-07): their terminals start without the terminal gate's question, as
 * for a user's existing projects. Kodare's own `known-folders.json` (canonical roots); the folders must exist.
 */
export function writeKnownFolders(roots: string[]) {
  mkdirSync(join(tmp, "config/kodare"), { recursive: true });
  writeFileSync(
    join(tmp, "config/kodare/known-folders.json"),
    JSON.stringify({ version: 1, roots: roots.map((r) => realpathSync(r)) }),
  );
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
 *
 * `mode` "gnome" starts a headless GNOME Shell instead (its HOME, XDG folders and runtime folder the run's own; readied
 * with [GNOME_READY]); "x11" starts the headless KWin with its Xwayland and points the environment at that X display
 * only (no Wayland socket, GDK_BACKEND=x11), never at the user's (T-INV-72, STAB-23).
 */
export async function startVirtualDisplay(mode: string = "virtual") {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (!runtime) throw new Error("XDG_RUNTIME_DIR is not set: cannot start the virtual display");
  const gnome = mode === "gnome";
  const x11 = mode === "x11";
  const program = gnome ? "gnome-shell" : "kwin_wayland";
  const probe = spawnSync(program, ["--version"], { encoding: "utf8" });
  if (probe.error)
    throw new Error(
      gnome
        ? "gnome-shell not found: E2E_DISPLAY=gnome runs the tests on a headless GNOME Shell (package gnome-shell)"
        : "kwin_wayland not found: the E2E tests run on a headless KWin (Fedora package kwin), " +
            "or set E2E_DISPLAY=host to run them on your desktop",
    );
  const socket = `wayland-kodare-e2e-${process.pid}`;
  // x11: KWin starts its Xwayland and runs a "session" program with DISPLAY and XAUTHORITY set, which writes them to
  // x11File and waits.
  const x11File = join(root, "e2e/.x11-display");
  const x11Session = join(root, "e2e/.x11-session.sh");
  rmSync(x11File, { force: true });
  // gnome: a session program in GNOME Shell's runtime folder writes the session bus's address there (for the Eval
  // that readies the shell) and starts the shell.
  if (gnome) {
    gnomeRuntime = join(runtime, `kodare-e2e-gnome-${process.pid}`);
    removeGnomeRuntime(gnomeRuntime);
    mkdirSync(gnomeRuntime, { mode: 0o700 });
    writeFileSync(
      join(gnomeRuntime, "session.sh"),
      `#!/bin/sh\nprintf '%s\\n' "$DBUS_SESSION_BUS_ADDRESS" > "$XDG_RUNTIME_DIR/bus.part"\n` +
        `mv "$XDG_RUNTIME_DIR/bus.part" "$XDG_RUNTIME_DIR/bus"\n` +
        "exec gnome-shell --headless --wayland --no-x11 --unsafe-mode --virtual-monitor 1600x1000 \\\n" +
        '  --wayland-display "$1"\n',
      { mode: 0o755 },
    );
  }
  if (x11)
    writeFileSync(
      x11Session,
      `#!/bin/sh\nprintf '%s\\n%s\\n' "$DISPLAY" "$XAUTHORITY" > "$E2E_X11_FILE.part"\n` +
        `mv "$E2E_X11_FILE.part" "$E2E_X11_FILE"\nexec sleep infinity\n`,
      { mode: 0o755 },
    );
  const compositor = gnome
    ? ['dbus-run-session -- "$3" "$1" &']
    : [
        'dbus-run-session -- kwin_wayland --virtual --socket "$1" --width 1600 --height 1000 \\',
        "  --no-lockscreen --no-global-shortcuts --no-kactivities \\",
        x11 ? '  --xwayland --exit-with-session "$3" &' : "  &",
      ];
  const script = [
    ...compositor,
    "k=$!",
    'while kill -0 "$2" 2>/dev/null && kill -0 "$k" 2>/dev/null; do sleep 1; done',
    "kill -- -$$ 2>/dev/null",
  ].join("\n");
  const env = { ...process.env };
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
  if (gnome) {
    // GNOME Shell writes its state (dconf, ~/.local/share/gnome-shell, ibus) where HOME and XDG say: a folder of
    // the run's own, never the user's.
    const home = join(root, "e2e/.gnome-home");
    rmSync(home, { recursive: true, force: true });
    for (const d of ["config", "data", "cache", "state"])
      mkdirSync(join(home, d), { recursive: true });
    Object.assign(env, {
      HOME: home,
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_DATA_HOME: join(home, "data"),
      XDG_CACHE_HOME: join(home, "cache"),
      XDG_STATE_HOME: join(home, "state"),
      XDG_RUNTIME_DIR: gnomeRuntime,
    });
  }
  const logName = gnome ? "e2e/.gnome-shell.log" : "e2e/.kwin.log";
  const log = openSync(join(root, logName), "w");
  const kwin = spawn(
    "sh",
    [
      "-c",
      script,
      "kodare-e2e-display",
      socket,
      String(process.pid),
      gnomeRuntime ? join(gnomeRuntime, "session.sh") : x11Session,
    ],
    { stdio: ["ignore", log, log], detached: true, env: { ...env, E2E_X11_FILE: x11File } },
  );
  closeSync(log);
  kwin.unref();
  virtualDisplay = kwin.pid;
  const socketPath = join(gnomeRuntime ?? runtime, socket);
  virtualSocket = socketPath;
  process.once("exit", stopVirtualDisplay);
  let exited = false;
  kwin.once("exit", () => (exited = true));
  const deadline = Date.now() + 15_000;
  const ready = () =>
    existsSync(socketPath) &&
    (!x11 || existsSync(x11File)) &&
    (!gnomeRuntime || existsSync(join(gnomeRuntime, "bus")));
  while (!ready()) {
    if (exited)
      throw new Error(`the virtual display (${program}) exited during startup: see ${logName}`);
    if (Date.now() > deadline)
      throw new Error(`the virtual display (${program}) did not start within 15 s: see ${logName}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_SOCKET;
  if (x11) {
    // Only the hidden X server: no Wayland socket at all, so GTK cannot pick the nested KWin's Wayland side either.
    const [display, xauthority] = readFileSync(x11File, "utf8").split("\n");
    if (!display?.startsWith(":")) throw new Error(`no X display from Xwayland: see ${logName}`);
    delete process.env.WAYLAND_DISPLAY;
    process.env.DISPLAY = display;
    if (xauthority) process.env.XAUTHORITY = xauthority;
    process.env.GDK_BACKEND = "x11";
    return;
  }
  if (gnomeRuntime) await readyGnome(gnomeRuntime, logName);
  // GNOME Shell's socket is in its own runtime folder: by its absolute path.
  process.env.WAYLAND_DISPLAY = gnomeRuntime ? socketPath : socket;
  process.env.GDK_BACKEND = "wayland";
}

/** Runs [GNOME_READY] in the headless GNOME Shell whose runtime folder is `dir`, once its D-Bus interface is up. */
async function readyGnome(dir: string, logName: string) {
  const address = readFileSync(join(dir, "bus"), "utf8").trim();
  const env = { ...process.env, DBUS_SESSION_BUS_ADDRESS: address };
  const call = [
    "call",
    "--session",
    "--dest",
    "org.gnome.Shell",
    "--object-path",
    "/org/gnome/Shell",
  ];
  const deadline = Date.now() + 20_000;
  for (;;) {
    const res = spawnSync("gdbus", [...call, "--method", "org.gnome.Shell.Eval", GNOME_READY], {
      env,
      encoding: "utf8",
      timeout: 20_000,
    });
    if ((res.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
      throw new Error(
        "gdbus not found: E2E_DISPLAY=gnome readies GNOME Shell with it (package glib2)",
      );
    if (res.status === 0 && res.stdout.startsWith("(true,")) return;
    if (Date.now() > deadline)
      throw new Error(
        `GNOME Shell could not be readied for the tests (${`${res.stdout}${res.stderr}`.trim()}): see ${logName}`,
      );
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Waits (synchronously, as the exit handler must) for `ms` milliseconds. */
function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Removes GNOME Shell's runtime folder once nothing is mounted in it: the session's FUSE file systems (gvfsd-fuse, the
 * document portal) unmount as their services end; any left are unmounted lazily first. With a mount still there the
 * folder is left alone (never a recursive delete through a mount).
 */
function removeGnomeRuntime(dir: string) {
  if (!existsSync(dir)) return;
  const mounts = () =>
    readFileSync("/proc/mounts", "utf8")
      .split("\n")
      .map((line) => line.split(" ")[1] ?? "")
      .filter((point) => point.startsWith(`${dir}/`));
  for (const point of mounts())
    if (spawnSync("fusermount3", ["-u", "-z", point]).status !== 0)
      spawnSync("fusermount", ["-u", "-z", point]);
  const left = mounts();
  if (left.length > 0) {
    console.error(`e2e: ${left.join(", ")} still mounted: ${dir} is left in place`);
    return;
  }
  rmSync(dir, { recursive: true, force: true });
}

/** Ends the headless KWin and everything in its process group (synchronous: also runs from the exit handler). */
export function stopVirtualDisplay() {
  if (virtualDisplay === undefined) return;
  try {
    process.kill(-virtualDisplay, "SIGTERM");
  } catch {
    // Already gone.
  }
  const group = virtualDisplay;
  virtualDisplay = undefined;
  if (virtualSocket)
    for (const f of [virtualSocket, `${virtualSocket}.lock`]) rmSync(f, { force: true });
  virtualSocket = undefined;
  if (gnomeRuntime) {
    // Its services end with the group (up to 5 s), and with them their mounts.
    for (let i = 0; i < 50; i++) {
      try {
        process.kill(-group, 0);
      } catch {
        break;
      }
      sleepSync(100);
    }
    removeGnomeRuntime(gnomeRuntime);
    gnomeRuntime = undefined;
  }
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
      if (HIDDEN_DISPLAYS.includes(DISPLAY_MODE)) await startVirtualDisplay(DISPLAY_MODE);
    } catch (e) {
      console.error(`e2e: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    }
  },

  onComplete() {
    stopVirtualDisplay();
    stopOrphanedSecretServices();
    // The runtime folder is in the user's (a tmpfs): nothing is left there (`<tmp>/run` then points at nothing).
    try {
      rmSync(RUNTIME, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      rmSync(`${RUNTIME}-old`, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Still in use: emptied at the next start.
    }
  },

  async beforeSession(_config, _capabilities, specs) {
    if (await portOpen(PORT))
      throw new Error(`port ${PORT} is already in use (stale tauri-driver?)`);
    freshTmp();
    for (const d of ["home", "config", "data", "cache", "state"])
      mkdirSync(join(tmp, d), { recursive: true });
    // First on the app's PATH, empty unless a spec puts a fake there (github.e2e.ts's `gh`, D-264).
    mkdirSync(E2E_BIN, { recursive: true });
    // The Jira spec (T-INV-47, D-264, D-265): the canary token in the environment, the way a user can give it, and the
    // switch that sends the E2E build's Jira requests to the spec's fake. Other specs run without both.
    const jira = specs.some(isJiraSpec)
      ? { KODARE_JIRA_TOKEN: E2E_JIRA_TOKEN, KODARE_E2E_JIRA_BASE: E2E_JIRA_BASE }
      : {};
    freshRuntime();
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
        // The specs check the dark palette; `system` would follow the desktop (its portal is reachable from the
        // private bus too) and make the run depend on the machine (T-THEME-c).
        appearance: { theme: "dark" },
      }),
    );
    // The specs' folders were "opened before" (T-INV-11): their terminals start at once. gate.e2e.ts opens a folder
    // of its own to meet the gate.
    writeKnownFolders(E2E_PROJECTS);

    // The driver's output (the app's stdout and stderr among it) goes to the console and to E2E_APP_OUTPUT, which
    // jira.e2e.ts sweeps for the canary token (D-265).
    const ports = ["--port", String(PORT), "--native-port", String(PORT + 1)];
    tauriDriver = spawn("dbus-run-session", ["--", tauriDriverBin, ...ports], {
      stdio: [null, "pipe", "pipe"],
      detached: true, // own process group, so afterSession can stop the bus, driver and app together
      env: {
        ...process.env,
        PATH: [E2E_BIN, process.env.PATH].filter(Boolean).join(":"),
        ...jira,
        // E2E_HOME: the screenshot run (T-PUB-09) keeps the real HOME, so Claude Code is logged in and paths read ~.
        HOME: process.env.E2E_HOME ?? join(tmp, "home"),
        // Claude Code's settings are found through CLAUDE_CONFIG_DIR before HOME: a run started from inside Claude
        // Code must not let a theme switch (claude.followTheme, T-THEME-d) or the usage hook reach the real ones.
        ...(process.env.E2E_HOME ? {} : { CLAUDE_CONFIG_DIR: undefined }),
        XDG_CONFIG_HOME: join(tmp, "config"),
        XDG_DATA_HOME: join(tmp, "data"),
        XDG_CACHE_HOME: join(tmp, "cache"),
        XDG_STATE_HOME: join(tmp, "state"),
        // Own runtime folder, so the save backups (fs/backup.rs) start empty and stay out of the user's; the display
        // is still reached, by its absolute socket path. The short folder itself, not the `<tmp>/run` link: WebKit
        // builds its socket path from the variable as it is (TASK-000055).
        XDG_RUNTIME_DIR: RUNTIME,
        ...waylandDisplay(),
        // Own single-instance name, so the app under test never hands over to an open `tauri dev` (F-T-M1-08-05).
        KODARE_DBUS_ID: "app.kodare.e2e",
      },
    });
    const output = createWriteStream(E2E_APP_OUTPUT);
    tauriDriver.stdout?.on(
      "data",
      (chunk: Buffer) => (output.write(chunk), process.stdout.write(chunk)),
    );
    tauriDriver.stderr?.on(
      "data",
      (chunk: Buffer) => (output.write(chunk), process.stderr.write(chunk)),
    );
    tauriDriver.once("close", () => output.end());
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
    stopOrphanedSecretServices();
  },
};

/**
 * Stops a secret service (`ksecretd`, `gnome-keyring-daemon`) left behind by an ended session: the app's keyring use
 * activates it through `systemd --user`, so it is not in the session's process group and outlives the session's
 * private bus. Only one whose bus is a private `/tmp/dbus-*` socket that no longer exists — never the user's own
 * (`/run/user/<uid>/bus`). Each leaked one held a process and, with them, the user's inotify instances (2026-12-01).
 */
export function stopOrphanedSecretServices() {
  let pids: string[];
  try {
    pids = readdirSync("/proc").filter((p) => /^\d+$/.test(p));
  } catch {
    return;
  }
  for (const pid of pids) {
    try {
      const comm = readFileSync(`/proc/${pid}/comm`, "utf8").trim();
      if (comm !== "ksecretd" && comm !== "gnome-keyring-d") continue;
      const bus = readFileSync(`/proc/${pid}/environ`, "utf8")
        .split("\0")
        .find((v) => v.startsWith("DBUS_SESSION_BUS_ADDRESS="));
      const path = /unix:path=(\/tmp\/dbus-[^,]+)/.exec(bus ?? "")?.[1];
      if (path && !existsSync(path)) process.kill(Number(pid), "SIGTERM");
    } catch {
      // Gone meanwhile, or not ours to read.
    }
  }
}

/**
 * Checks the display mode (and, on the host desktop, refuses a locked screen), then builds the app under test (or
 * checks the skipped build is current).
 */
function prepare() {
  if (!HIDDEN_DISPLAYS.includes(DISPLAY_MODE) && DISPLAY_MODE !== "host")
    throw new Error(
      `E2E_DISPLAY must be "virtual" (default), "gnome", "x11" or "host", not "${DISPLAY_MODE}"`,
    );
  // The virtual display has no lock screen: the user's session may be locked meanwhile.
  if (DISPLAY_MODE === "host") refuseLockedScreen();

  if (process.env.E2E_SKIP_BUILD) {
    // Local shortcut only: refuse to test a binary older than its sources.
    // The decision and task CLIs are built from the core and their own crates only (cargo leaves them alone
    // otherwise).
    const inputs: [string, string[]][] = [
      [application, BUILD_INPUTS],
      [E2E_DECISION_CLI, ["src-tauri/crates"]],
      [E2E_TASK_CLI, ["src-tauri/crates"]],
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
  // With the test-only switches (Cargo feature `test-support`, D-263): jira.e2e.ts's fake Jira. A release build has
  // none of them.
  const res = spawnSync(
    "npm",
    ["run", "tauri", "build", "--", "--debug", "--no-bundle", "--features", "test-support"],
    { cwd: root, stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: targetDir } },
  );
  if (res.status !== 0) throw new Error("debug build for e2e failed");
  // The CLIs Claude Code runs — kodare-decision (T-M7-07) and kodare-task (T-TASK-g): the same sources, into the same
  // target dir; the specs run them directly (E2E_DECISION_CLI, E2E_TASK_CLI), as Claude Code would in a terminal.
  const cli = spawnSync("cargo", ["build", "-p", "kodare-decision", "-p", "kodare-task"], {
    cwd: join(root, "src-tauri"),
    stdio: "inherit",
    env: { ...process.env, CARGO_TARGET_DIR: targetDir },
  });
  if (cli.status !== 0)
    throw new Error("debug build of kodare-decision / kodare-task for e2e failed");
}
