// The E2E tests (tauri-driver + WebKitWebDriver), by default on a private, invisible nested KWin.
// `E2E_DISPLAY`: `host` (the user's desktop), `gnome` (a headless GNOME Shell) or `x11` (the
// headless KWin's Xwayland). `E2E_PORT` moves the driver's ports for a run beside another;
// `E2E_SHARDS=1` runs one spec at a time.
// The app has a temporary HOME, XDG folders and D-Bus session bus: never the user's configuration,
// shell history or running Kodare.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync,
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
  AIWS_DIR,
  AIWS_SETTINGS,
  E2E_APPLICATION,
  E2E_APP_OUTPUT,
  E2E_BIN,
  E2E_DECISION_CLI,
  E2E_JIRA_BASE,
  E2E_JIRA_TOKEN,
  E2E_PORT,
  E2E_PROJECTS,
  E2E_ROOT,
  E2E_TARGET_DIR,
  E2E_TASK_CLI,
  E2E_TMP,
  isJiraSpec,
  projectsOf,
  shardPath,
  tmpOf,
} from "./paths";
import { servicePids } from "./helpers";
import { removeRuntimeDir } from "./runtimeDir";
import { SHARD, shardCount, shardSpecs, SPEC_SECONDS } from "./shards";

const root = E2E_ROOT;
const tmp = E2E_TMP;
const targetDir = E2E_TARGET_DIR;
const application = E2E_APPLICATION;
const tauriDriverBin = process.env.TAURI_DRIVER ?? join(homedir(), ".cargo/bin/tauri-driver");
/** What the window showed when a test failed: emptied by the next run. */
const FAILED = join(targetDir, "failed");
const SHARDS = shardCount();
const portOf = (shard: number) => E2E_PORT + 2 * shard;
const PORT = portOf(SHARD);

let tauriDriver: ChildProcess | undefined;

/**
 * Short and out of the worktree: WebKit's sandbox puts a socket at
 * `<folder>/webkitgtk/a11y-proxy-XXXXXX`, which must fit in 107 bytes, or the sandbox stays off.
 * `<tmp>/run` links here.
 */
const runtimeOf = (port: number) =>
  process.env.XDG_RUNTIME_DIR
    ? join(process.env.XDG_RUNTIME_DIR, `kodare-e2e-${port}`)
    : join(tmpdir(), `kodare-e2e-${userInfo().uid}-${port}`);
const RUNTIME = runtimeOf(PORT);

// Inherited from a Kodare terminal, they would lead the specs' `kodare-decision` and `kodare-task`
// to the real project's AI workspace.
for (const key of Object.keys(process.env)) if (key.startsWith("KODARE_")) delete process.env[key];
// Nor the activation token of the program that started the suite: the app would raise its window
// with it.
delete process.env.XDG_ACTIVATION_TOKEN;
delete process.env.DESKTOP_STARTUP_ID;

/** "virtual", "gnome", "x11" or "host". */
const DISPLAY_MODE = process.env.E2E_DISPLAY ?? "virtual";
const HIDDEN_DISPLAYS = ["virtual", "gnome", "x11"];
/** One per shard: each has its own keyboard focus and clipboard. */
type HiddenDisplay = {
  /** Its watchdog shell is the leader. */
  group: number;
  /** GNOME Shell leaves it and its lock behind. */
  socket: string;
  /**
   * GNOME Shell's own runtime folder: its session mounts FUSE file systems and keeps state there,
   * which must never land in the user's.
   */
  gnomeRuntime?: string;
};
let hiddenDisplays: HiddenDisplay[] = [];
/** Each shard's environment (JSON), from the launcher to the workers. */
const DISPLAYS_VAR = "E2E_SHARD_DISPLAYS";
if (process.env.WDIO_WORKER_ID && process.env[DISPLAYS_VAR])
  Object.assign(
    process.env,
    (JSON.parse(process.env[DISPLAYS_VAR]) as Record<string, string>[])[SHARD],
  );

/**
 * Run in the shell through its Eval (hence --unsafe-mode). A headless GNOME Shell has no input
 * device, so no window ever gets the keyboard focus, and its first start shows a modal welcome
 * dialog that keeps the focus: adds a virtual keyboard and pointer, closes the dialog and leaves
 * the overview.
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
 * What the binary is built from, for the E2E_SKIP_BUILD staleness check. Missing entries are
 * skipped.
 */
const BUILD_INPUTS = [
  "src",
  "assets",
  "index.html",
  "vite.config.ts",
  "tsconfig.app.json",
  "package.json",
  "package-lock.json",
  "build",
  "src-tauri/src",
  "src-tauri/crates",
  "src-tauri/capabilities",
  "src-tauri/permissions",
  "src-tauri/templates",
  "src-tauri/icons",
  "src-tauri/build.rs",
  "src-tauri/tauri.conf.json",
  "src-tauri/tauri.macos.conf.json",
  "src-tauri/tauri.windows.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
];

/** Of a file, or of any file below a directory; 0 when the path does not exist. */
function newestMtime(path: string): number {
  if (!existsSync(path)) return 0;
  const st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  return readdirSync(path).reduce((max, name) => Math.max(max, newestMtime(join(path, name))), 0);
}

/** Absolute, for an app given another XDG_RUNTIME_DIR. */
function waylandDisplay(): { WAYLAND_DISPLAY?: string } {
  const display = process.env.WAYLAND_DISPLAY;
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (!display || display.startsWith("/") || !runtime) return {};
  return { WAYLAND_DISPLAY: join(runtime, display) };
}

/**
 * Moved aside first: WebKit's sandboxed helpers may still write the previous app's cache, so a
 * plain removal can fail with ENOTEMPTY.
 */
function clearAside(dir: string) {
  // Beside it: E2E_TMP_DIR may be on another file system.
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

function freshRuntime() {
  clearAside(RUNTIME);
  mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
  symlinkSync(RUNTIME, join(tmp, "run"));
}

/**
 * Marks folders as opened before, so their terminals start without the gate's question. The folders
 * must exist.
 */
export function writeKnownFolders(roots: string[]) {
  mkdirSync(join(tmp, "config/kodare"), { recursive: true });
  writeFileSync(
    join(tmp, "config/kodare/known-folders.json"),
    JSON.stringify({ version: 1, roots: roots.map((r) => realpathSync(r)) }),
  );
}

/** Null without systemd-logind. */
function loginctl(...args: string[]): string | null {
  const res = spawnSync("loginctl", args, { encoding: "utf8" });
  return res.error || res.status !== 0 ? null : res.stdout.trim();
}

/** $XDG_SESSION_ID, else logind's display session, else one with a seat. */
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
 * WebKitWebDriver's pointer actions and screenshots hang while the host's screen is locked: fail at
 * once, unless E2E_ALLOW_LOCKED=1 or there is no logind.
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
 * Starts a hidden display per shard and points the environment at its socket only, so nothing can
 * fall back to the user's desktop. A watchdog shell leads the compositor's process group and ends
 * it when this process is gone, also after a SIGKILL.
 */
export async function startVirtualDisplay(mode: string = "virtual", shards = 1) {
  process.once("exit", stopVirtualDisplay);
  const displays = await Promise.all(
    Array.from({ length: shards }, (_, shard) => startDisplay(mode, shard)),
  );
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_DISPLAY;
  delete process.env.WAYLAND_SOCKET;
  Object.assign(process.env, displays[0]);
  process.env[DISPLAYS_VAR] = JSON.stringify(displays);
}

/** Returns the environment that leads to it. */
async function startDisplay(mode: string, shard: number): Promise<Record<string, string>> {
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
  const socket = shardPath(`wayland-kodare-e2e-${process.pid}`, shard);
  // KWin gives a "session" program DISPLAY and XAUTHORITY; it writes them here and waits.
  const x11File = shardPath(join(root, "e2e/.x11-display"), shard);
  const x11Session = join(root, "e2e/.x11-session.sh");
  let gnomeRuntime: string | undefined;
  rmSync(x11File, { force: true });
  // The session program writes the session bus's address there, for the Eval that readies the
  // shell.
  if (gnome) {
    gnomeRuntime = shardPath(join(runtime, `kodare-e2e-gnome-${process.pid}`), shard);
    removeRuntimeDir(gnomeRuntime);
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
        // The bus of its own, for `closeAsTheUserDoes` (helpers.ts).
        `dbus-run-session -- sh -c 'printf %s "$DBUS_SESSION_BUS_ADDRESS" > "$XDG_RUNTIME_DIR/$3.bus"; exec "$@"' \\`,
        '  sh kwin_wayland --socket "$1" --virtual --width 1600 --height 1000 \\',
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
    // GNOME Shell writes its state where HOME and XDG say: never the user's.
    const home = shardPath(join(root, "e2e/.gnome-home"), shard);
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
  const logName = `${shardPath(gnome ? "e2e/.gnome-shell" : "e2e/.kwin", shard)}.log`;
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
  const socketPath = join(gnomeRuntime ?? runtime, socket);
  if (kwin.pid) hiddenDisplays.push({ group: kwin.pid, socket: socketPath, gnomeRuntime });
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
  if (x11) {
    // No Wayland socket at all, so GTK cannot pick the nested KWin's Wayland side.
    const [display, xauthority] = readFileSync(x11File, "utf8").split("\n");
    if (!display?.startsWith(":")) throw new Error(`no X display from Xwayland: see ${logName}`);
    return {
      DISPLAY: display,
      ...(xauthority ? { XAUTHORITY: xauthority } : {}),
      GDK_BACKEND: "x11",
    };
  }
  if (gnomeRuntime) await readyGnome(gnomeRuntime, logName);
  // By its absolute path: it is in GNOME Shell's own runtime folder.
  return { WAYLAND_DISPLAY: gnomeRuntime ? socketPath : socket, GDK_BACKEND: "wayland" };
}

/** Once the shell's D-Bus interface is up. */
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

/** Synchronous, as the exit handler must be. */
function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Synchronous: also runs from the exit handler. */
export function stopVirtualDisplay() {
  const displays = hiddenDisplays;
  hiddenDisplays = [];
  for (const { group } of displays)
    try {
      process.kill(-group, "SIGTERM");
    } catch {
      // Already gone.
    }
  for (const { group, socket, gnomeRuntime } of displays) {
    for (const f of [socket, `${socket}.lock`, `${socket}.bus`]) rmSync(f, { force: true });
    if (!gnomeRuntime) continue;
    // Its services end with the group (up to 5 s), and with them their mounts.
    for (let i = 0; i < 50; i++) {
      try {
        process.kill(-group, 0);
      } catch {
        break;
      }
      sleepSync(100);
    }
    removeRuntimeDir(gnomeRuntime);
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
  hostname: "127.0.0.1",
  port: PORT,
  specs: Object.keys(SPEC_SECONDS).map((name) => `./specs/${name}.e2e.ts`),
  maxInstances: SHARDS,
  capabilities: shardSpecs(SHARDS).map(
    (specs, shard) =>
      ({
        // Tauri-specific, understood by tauri-driver.
        "tauri:options": { application, args: projectsOf(shard).slice(0, 2) },
        "wdio:maxInstances": 1,
        ...(SHARDS > 1 ? { "wdio:specs": specs.map((name) => `./specs/${name}.e2e.ts`) } : {}),
      }) as WebdriverIO.Capabilities,
  ),
  logLevel: "warn",
  reporters: ["spec"],
  framework: "mocha",
  // The tests of a spec run in order on shared app state.
  mochaOpts: {
    ui: "bdd",
    timeout: 60_000,
    bail: true,
  },

  // wdio logs an error thrown here and still runs the specs, against whatever binary exists: a
  // refusal ends the process.
  async onPrepare() {
    try {
      rmSync(FAILED, { recursive: true, force: true });
      prepare();
      if (HIDDEN_DISPLAYS.includes(DISPLAY_MODE)) await startVirtualDisplay(DISPLAY_MODE, SHARDS);
    } catch (e) {
      console.error(`e2e: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    }
  },

  onComplete(exitCode) {
    stopVirtualDisplay();
    stopOrphanedSecretServices();
    // The temporary folders stay after a failure, to look at until the next run.
    for (let shard = 0; shard < SHARDS; shard++)
      for (const dir of [runtimeOf(portOf(shard)), ...(exitCode === 0 ? [tmpOf(shard)] : [])])
        for (const d of [dir, `${dir}-old`])
          try {
            rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    mkdirSync(E2E_BIN, { recursive: true });
    // Only for this spec: the canary token as a user can give it, and the switch to the fake.
    const jira = specs.some(isJiraSpec)
      ? { KODARE_JIRA_TOKEN: E2E_JIRA_TOKEN, KODARE_E2E_JIRA_BASE: E2E_JIRA_BASE }
      : {};
    freshRuntime();
    for (const p of E2E_PROJECTS) mkdirSync(p, { recursive: true });
    // Gamma has no AI workspace until a spec gives it one: opening a project never creates it.
    for (const p of E2E_PROJECTS.slice(0, 2)) {
      mkdirSync(join(p, AIWS_DIR), { recursive: true });
      writeFileSync(join(p, ".kodare/settings.json"), JSON.stringify(AIWS_SETTINGS));
    }
    // Never the real Claude Code: one that ends at once leaves the upper terminal as a plain shell.
    writeFileSync(join(E2E_BIN, "claude"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(E2E_BIN, "claude"), 0o755);
    // Nor the user's own `gh`: this one is not logged in.
    writeFileSync(join(E2E_BIN, "gh"), "#!/bin/sh\necho 'run: gh auth login' >&2\nexit 4\n");
    chmodSync(join(E2E_BIN, "gh"), 0o755);
    mkdirSync(join(tmp, "config/kodare"), { recursive: true });
    writeFileSync(
      join(tmp, "config/kodare/settings.json"),
      JSON.stringify({
        claude: { autoInstall: false },
        // `system` would follow the desktop, whose portal the private bus can reach.
        appearance: { theme: "dark" },
      }),
    );
    // Opened before: their terminals start without the gate's question.
    writeKnownFolders(E2E_PROJECTS);

    const ports = ["--port", String(PORT), "--native-port", String(PORT + 1)];
    tauriDriver = spawn("dbus-run-session", ["--", tauriDriverBin, ...ports], {
      stdio: [null, "pipe", "pipe"],
      detached: true, // own process group, so afterSession can stop the bus, driver and app together
      env: {
        ...process.env,
        PATH: [E2E_BIN, process.env.PATH].filter(Boolean).join(":"),
        ...jira,
        // The screenshot run keeps the real HOME.
        HOME: process.env.E2E_HOME ?? join(tmp, "home"),
        // Found before HOME: a run started inside Claude Code must not write to the real settings.
        ...(process.env.E2E_HOME ? {} : { CLAUDE_CONFIG_DIR: undefined }),
        XDG_CONFIG_HOME: join(tmp, "config"),
        XDG_DATA_HOME: join(tmp, "data"),
        XDG_CACHE_HOME: join(tmp, "cache"),
        XDG_STATE_HOME: join(tmp, "state"),
        // The short folder itself, not the `<tmp>/run` link: WebKit builds its socket path from the
        // variable as it is.
        XDG_RUNTIME_DIR: RUNTIME,
        ...waylandDisplay(),
        // Its own single-instance name, so it never hands over to an open `tauri dev`.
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
    // A worker ended without afterSession (Ctrl+C) would leave the driver holding the port.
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

  // The app opens alpha, then shows beta: a `.project:not([hidden])` lookup before that finds
  // alpha's element, which is then hidden.
  async before() {
    await $(".project[aria-label='beta']:not([hidden])").waitForExist({ timeout: 15_000 });
  },

  // A failure that does not come back can only be explained by what was seen then.
  async afterTest(test, _context, { passed, error }) {
    if (passed) return;
    const file = join(
      FAILED,
      `${test.parent} ${test.title}`.replace(/[^\w-]+/g, "-").slice(0, 120),
    );
    try {
      mkdirSync(FAILED, { recursive: true });
      const shown = await browser.execute(() => {
        const texts = (of: string) =>
          [...document.querySelectorAll<HTMLElement>(of)]
            .filter((e) => e.offsetParent !== null || e.getClientRects().length > 0)
            .map((e) => {
              const { top, bottom, left, right } = e.getBoundingClientRect();
              return `${[top, bottom, left, right].map(Math.round).join(" ")}  ${e.innerText.replace(/\s+/g, " ")}`;
            });
        return [
          "Notices (top bottom left right):",
          ...texts(".notice, .dialog-card"),
          "Widgets:",
          ...texts("section.widget"),
        ].join("\n");
      });
      writeFileSync(`${file}.txt`, `${error?.message ?? ""}\n\n${shown}\n`);
      await browser.saveScreenshot(`${file}.png`);
      console.log(`e2e: what the window showed is in ${file}.png and .txt`);
    } catch (e) {
      console.log(
        `e2e: the window could not be read: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  },

  async afterSession() {
    const pid = tauriDriver?.pid;
    if (!pid) return;
    process.kill(-pid, "SIGTERM");
    // So the next spec starts on a clean folder and port.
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
    // In a group of its own; it waits for the next window when the last one was killed.
    for (const service of servicePids()) process.kill(service, "SIGTERM");
    stopOrphanedSecretServices();
  },
};

/**
 * `ksecretd` or `gnome-keyring-daemon`, activated through `systemd --user` by the app's keyring
 * use, outlives the session's bus and holds inotify instances. Only one whose bus is a private
 * `/tmp/dbus-*` socket that no longer exists: never the user's own (`/run/user/<uid>/bus`).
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

/** Checks the display, then builds the app or checks that the skipped build is current. */
function prepare() {
  if (!HIDDEN_DISPLAYS.includes(DISPLAY_MODE) && DISPLAY_MODE !== "host")
    throw new Error(
      `E2E_DISPLAY must be "virtual" (default), "gnome", "x11" or "host", not "${DISPLAY_MODE}"`,
    );
  if (DISPLAY_MODE === "host") refuseLockedScreen();

  if (process.env.E2E_SKIP_BUILD) {
    // cargo leaves the CLIs alone when only the app's sources changed.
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
  // The Cargo feature `test-support` holds the test-only switches (the fake Jira); a release build
  // has none of them.
  const res = spawnSync(
    "npm",
    ["run", "tauri", "build", "--", "--debug", "--no-bundle", "--features", "test-support"],
    { cwd: root, stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: targetDir } },
  );
  if (res.status !== 0) throw new Error("debug build for e2e failed");
  // The specs run them as Claude Code would in a terminal.
  const cli = spawnSync("cargo", ["build", "-p", "kodare-decision", "-p", "kodare-task"], {
    cwd: join(root, "src-tauri"),
    stdio: "inherit",
    env: { ...process.env, CARGO_TARGET_DIR: targetDir },
  });
  if (cli.status !== 0)
    throw new Error("debug build of kodare-decision / kodare-task for e2e failed");
}
