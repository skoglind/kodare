// Kodare with Orca, unseen and unheard: a session of its own with an accessibility bus, a hidden
// KWin display and real keys through it. What Orca says is printed.
//   node e2e/screenReader.ts start [<kodare>]   the debug build of the E2E runs by default
//   node e2e/screenReader.ts keys Tab Control+p "text:units" Return
//   node e2e/screenReader.ts said               what was said since the last call
//   node e2e/screenReader.ts press "Tasks"      the control with that name, as a screen reader presses it
//   node e2e/screenReader.ts walk               asks for the style at each place of every text, which has ended
//                                               WebKitGTK's web process; fails when it does
//   node e2e/screenReader.ts stop
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { makeDemoProjects } from "./shots/demo.ts";

const ROOT = resolve(import.meta.dirname, "..");
/** Short: WebKit's sandbox puts a socket below it, which must fit in 107 bytes. */
const DIR = `/tmp/kodare-sr-${userInfo().uid}`;
const at = (...p: string[]) => join(DIR, ...p);
const SPOKEN = at("orca.log");
const READ = at("said-until");

/** Nothing of the caller's session: no display, sound, bus, or Kodare terminal. */
const ENV: Record<string, string> = {
  PATH: `${at("bin")}:/usr/bin:/bin`,
  LANG: "en_US.UTF-8",
  USER: userInfo().username,
  SHELL: "/bin/sh",
  HOME: at("home"),
  XDG_CONFIG_HOME: at("config"),
  XDG_DATA_HOME: at("data"),
  XDG_STATE_HOME: at("state"),
  XDG_CACHE_HOME: at("cache"),
  XDG_RUNTIME_DIR: at("run"),
  XDG_SESSION_TYPE: "wayland",
  // No sound server, and no sound card without one.
  PULSE_SERVER: "unix:/nonexistent",
  PIPEWIRE_REMOTE: "/nonexistent",
  ALSA_CONFIG_PATH: "/dev/null",
  // The keys of `keys` come through KWin's fake input.
  KWIN_WAYLAND_NO_PERMISSION_CHECKS: "1",
  WAYLAND_DISPLAY: "wayland-sr",
  GDK_BACKEND: "wayland",
  // dbus-broker would start its services through the user's systemd.
  ATSPI_DBUS_IMPLEMENTATION: "dbus-daemon",
};

/** Only these start on the session's bus: no portal, keyring or file manager. */
const BUS = `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:tmpdir=/tmp</listen>
  <auth>EXTERNAL</auth>
  <servicedir>${at("services")}</servicedir>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`;

/** A voice that says nothing: the "synthesizer" is `true`. */
const SPEECHD = `LogLevel 3
LogDir "${at("log")}"
AudioOutputMethod "libao"
AddModule "silent" "sd_generic" "silent.conf"
DefaultModule silent
`;
const SILENT = `GenericExecuteSynth "true"
GenericCmdDependency "true"
AddVoice "en" "MALE1" "silent"
DefaultVoice "silent"
`;

/** Kodare's page over AT-SPI: `walk`, or `press` and a control's name. */
const PAGE = `import atexit
import os
import signal
import sys
import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

def every(o):
    yield o
    for i in range(o.get_child_count()):
        child = o.get_child_at_index(i)
        if child:
            yield from every(child)

def window():
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app and app.get_name() == "app.kodare.Kodare":
            return app
    sys.exit("Kodare is not on the accessibility bus")

kodare = window()
# Orca asks on its own: a crash that it causes would be blamed on the text the walk is at. Held after the search, as
# a held program does not tell its name.
for pid in map(int, filter(None, sys.argv[1].split(","))):
    os.kill(pid, signal.SIGSTOP)
    atexit.register(os.kill, pid, signal.SIGCONT)

def path(o):
    names = []
    while o and o.get_role_name() != "document web":
        names.append(o.get_role_name() + (" '" + o.get_name()[:40] + "'" if o.get_name() else ""))
        o = o.get_parent()
    return " < ".join(names[:6])

if sys.argv[2] == "press":
    # By the start of its name: a tab ends with its count.
    for o in every(kodare):
        if o.get_name().lower().startswith(sys.argv[3].lower()) and o.get_action_iface():
            Atspi.Action.do_action(o, 0)
            sys.exit(0)
    sys.exit("no control is named " + sys.argv[3])

texts = places = 0
at = "nothing"
try:
    for o in every(kodare):
        if not o.get_text_iface():
            continue
        texts += 1
        at = path(o)
        text = Atspi.Text.get_text(o, 0, -1)
        for i in range(Atspi.Text.get_character_count(o)):
            places += 1
            at = "place " + str(i) + " of " + str(len(text)) + " in " + path(o) + ": " + repr(text[-60:])
            Atspi.Text.get_attribute_run(o, i, True)
except Exception as e:
    sys.exit("ended at " + at)
print("  " + str(texts) + " texts, " + str(places) + " places")
`;

const SESSION = `set -u
printf %s "$DBUS_SESSION_BUS_ADDRESS" > ${at("bus")}
kwin_wayland --socket wayland-sr --virtual --width 1600 --height 1000 \\
  --no-lockscreen --no-global-shortcuts --no-kactivities > ${at("log/kwin.log")} 2>&1 &
until [ -S ${at("run/wayland-sr")} ]; do sleep 0.1; done
/usr/libexec/at-spi-bus-launcher --launch-immediately > ${at("log/a11y.log")} 2>&1 &
gdbus wait --session org.a11y.Bus
# Its bus may not start it: SELinux.
/usr/libexec/at-spi2-registryd >> ${at("log/a11y.log")} 2>&1 &
gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \\
  --method org.freedesktop.DBus.Properties.Set org.a11y.Status ScreenReaderEnabled '<true>'
dconf write /org/gnome/orca/default/braille/enabled false
dconf write /org/gnome/orca/default/typing-echo/key-echo false
# A keyboard that stays: without one the window loses the focus between two calls.
"$2" "$3" hold > ${at("log/hold.log")} 2>&1 &
orca --debug-file ${SPOKEN} > ${at("log/orca.log")} 2>&1 &
sleep 3
"$1" ${at("projects/aurora")} > ${at("log/kodare.log")} 2>&1 &
wait
`;

function prepare(kodare: string) {
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { mode: 0o700 });
  for (const d of ["bin", "home", "config/kodare", "data", "state", "cache", "log", "services"])
    mkdirSync(at(d), { recursive: true });
  mkdirSync(at("run"), { mode: 0o700 });
  mkdirSync(at("config/speech-dispatcher/modules"), { recursive: true });
  writeFileSync(at("bus.conf"), BUS);
  for (const s of ["org.a11y.Bus", "ca.desrt.dconf"])
    copyFileSync(`/usr/share/dbus-1/services/${s}.service`, at("services", `${s}.service`));
  writeFileSync(at("config/speech-dispatcher/speechd.conf"), SPEECHD);
  writeFileSync(at("config/speech-dispatcher/modules/silent.conf"), SILENT);
  mkdirSync(at("data/orca"), { recursive: true });
  writeFileSync(
    at("data/orca/orca-customizations.py"),
    "from orca import debug\ndebug.debugFile.reconfigure(line_buffering=True)\n",
  );
  writeFileSync(at("home/.libao"), "default_driver=null\n");
  // Never the user's own Claude Code and GitHub login.
  writeFileSync(at("bin/claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(at("bin/gh"), "#!/bin/sh\nexit 4\n", { mode: 0o755 });
  writeFileSync(at("home/.gitconfig"), "[user]\n\tname = Demo\n\temail = demo@example.com\n");
  const bin = dirname(kodare);
  const { aurora } = makeDemoProjects(at("projects"), {
    decision: join(bin, "kodare-decision"),
    task: join(bin, "kodare-task"),
  });
  const pictures = join(aurora, ".kodare/pictures");
  mkdirSync(pictures, { recursive: true });
  const icon = join(ROOT, "src-tauri/icons/128x128.png");
  copyFileSync(icon, join(pictures, "week-view.png"));
  copyFileSync(icon, join(pictures, "settings-dialog.png"));
  writeFileSync(
    at("config/kodare/settings.json"),
    JSON.stringify({ claude: { autoInstall: false }, appearance: { theme: "dark" } }),
  );
  writeFileSync(
    at("config/kodare/known-folders.json"),
    JSON.stringify({ version: 1, roots: [aurora] }),
  );
}

async function start(kodare: string) {
  if (!existsSync(kodare)) throw new Error(`${kodare} is missing: build it, or name another`);
  if (existsSync(at("pid"))) throw new Error("it is running already: stop it first");
  prepare(kodare);
  const log = openSync(at("log/session.log"), "w");
  const child = spawn(
    "dbus-run-session",
    [
      `--config-file=${at("bus.conf")}`,
      "--",
      "sh",
      "-c",
      SESSION,
      "sh",
      kodare,
      process.execPath,
      import.meta.filename,
    ],
    { env: ENV, cwd: at("home"), detached: true, stdio: ["ignore", log, log] },
  );
  child.unref();
  writeFileSync(at("pid"), String(child.pid));
  writeFileSync(READ, "0");
  await sleep(8_000);
  await quiet();
  said();
}

/** Every process with this session's HOME: some leave the group. */
function stop() {
  const mine = () =>
    readdirSync("/proc").filter((pid) => {
      if (!/^\d+$/.test(pid)) return false;
      try {
        return readFileSync(`/proc/${pid}/environ`, "latin1")
          .split("\0")
          .includes(`XDG_CONFIG_HOME=${ENV.XDG_CONFIG_HOME}`);
      } catch {
        return false;
      }
    });
  const group = existsSync(at("pid")) ? -Number(readFileSync(at("pid"), "utf8")) : 0;
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    try {
      if (group) process.kill(group, signal);
    } catch {
      // Gone already.
    }
    for (const pid of mine())
      try {
        process.kill(Number(pid), signal);
      } catch {
        // Gone meanwhile.
      }
    spawnSync("sleep", ["1"]);
  }
  rmSync(DIR, { recursive: true, force: true });
}

const spoken = () => (existsSync(SPOKEN) ? readFileSync(SPOKEN, "utf8") : "");

function said() {
  const all = spoken();
  const from = Number(readFileSync(READ, "utf8"));
  for (const m of all.slice(from).matchAll(/SPEECH OUTPUT: '([\s\S]*?)'(?: \{| ACSS|\n)/g))
    console.log(`  ${m[1]!.replaceAll("\n", " / ")}`);
  writeFileSync(READ, String(all.length));
}

/** The session's processes with that name (15 characters at most). */
const processes = (name: string) =>
  readdirSync("/proc").filter((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      return (
        readFileSync(`/proc/${pid}/comm`, "utf8").trim() === name &&
        readFileSync(`/proc/${pid}/environ`, "latin1").includes(`HOME=${ENV.HOME}\0`)
      );
    } catch {
      return false;
    }
  });
/** Another one after a crash. */
const webProcess = () => processes("WebKitWebProces").join();

function page(...args: string[]) {
  const before = webProcess();
  const env = { ...ENV, DBUS_SESSION_BUS_ADDRESS: readFileSync(at("bus"), "utf8") };
  const orca = processes("orca");
  // One that an interrupted walk left held.
  for (const pid of orca) process.kill(Number(pid), "SIGCONT");
  const run = spawnSync("python3", ["-I", "-c", PAGE, orca.join(), ...args], {
    env,
    encoding: "utf8",
  });
  spawnSync("sleep", ["0.5"]);
  const after = webProcess();
  process.stdout.write(run.stdout);
  if (run.status !== 0 || before === "" || before !== after)
    throw new Error(
      `${run.stderr.trim()} (web process ${before || "none"}, then ${after || "none"})`,
    );
}

/** Until Orca has been silent for a while. */
async function quiet() {
  await sleep(1_200);
  let last = -1;
  for (let i = 0; i < 20; i++) {
    const now = [...spoken().matchAll(/SPEECH OUTPUT/g)].length;
    if (now === last) return;
    last = now;
    await sleep(900);
  }
}

/** Linux key codes of a US keyboard. */
const CODES: Record<string, number> = {
  Escape: 1,
  BackSpace: 14,
  Tab: 15,
  Return: 28,
  Control: 29,
  Shift: 42,
  Alt: 56,
  space: 57,
  CapsLock: 58,
  F2: 60,
  F6: 64,
  Home: 102,
  Up: 103,
  PageUp: 104,
  Left: 105,
  Right: 106,
  End: 107,
  Down: 108,
  PageDown: 109,
  Insert: 110,
  Delete: 111,
  Menu: 127,
};
for (const [first, row] of [
  [2, "1234567890-="],
  [16, "qwertyuiop[]"],
  [30, "asdfghjkl;'`"],
  [43, "\\zxcvbnm,./"],
] as const)
  [...row].forEach((c, i) => (CODES[c] = first + i));
const SHIFTED = Object.fromEntries(
  [...'!@#$%^&*()_+{}:"~|<>?'].map((c, i) => [c, "1234567890-=[];'`\\,./"[i]!]),
);

/** `Control+Shift+p` as key codes; the last is the key. */
function chord(name: string): number[] {
  const parts = name.length > 1 ? name.split("+") : [name];
  return parts.flatMap((p) => {
    if (CODES[p] !== undefined) return [CODES[p]!];
    if (p === " ") return [CODES.space!];
    const plain = SHIFTED[p] ?? (p.toLowerCase() !== p ? p.toLowerCase() : undefined);
    if (plain === undefined || CODES[plain] === undefined) throw new Error(`no key ${p}`);
    return [CODES.Shift!, CODES[plain]!];
  });
}

/** The few messages of Wayland that KWin's fake input needs (org_kde_kwin_fake_input 4). */
class Keyboard {
  private socket = connect(at("run/wayland-sr"));
  private got = Buffer.alloc(0);
  private bound: Promise<void>;
  constructor() {
    this.bound = new Promise((done, fail) => {
      this.socket.on("error", fail);
      this.socket.on("data", (d) => {
        this.got = Buffer.concat([this.got, d]);
        while (this.got.length >= 8 && this.got.length >= this.got.readUInt16LE(6)) {
          const message = this.got.subarray(0, this.got.readUInt16LE(6));
          this.got = this.got.subarray(message.length);
          // wl_registry.global: name, interface, version.
          if (message.readUInt32LE(0) !== 2 || message.readUInt16LE(4) !== 0) continue;
          const length = message.readUInt32LE(12);
          if (message.toString("latin1", 16, 15 + length) !== "org_kde_kwin_fake_input") continue;
          const name = message.readUInt32LE(8);
          this.send(2, 0, name, "org_kde_kwin_fake_input", 4, 3);
          this.send(3, 0, "Kodare", "screen reader trial");
          done();
        }
      });
    });
    this.send(1, 1, 2); // wl_display.get_registry
  }
  private send(object: number, opcode: number, ...args: (number | string)[]) {
    const body = Buffer.concat(
      args.map((a) => {
        if (typeof a === "number") return Buffer.from(Uint32Array.of(a).buffer);
        const text = Buffer.alloc(4 + Math.ceil((a.length + 1) / 4) * 4);
        text.writeUInt32LE(a.length + 1);
        text.write(a, 4, "latin1");
        return text;
      }),
    );
    const head = Buffer.alloc(8);
    head.writeUInt32LE(object);
    head.writeUInt16LE(opcode, 4);
    head.writeUInt16LE(8 + body.length, 6);
    this.socket.write(Buffer.concat([head, body]));
  }
  async press(codes: number[]) {
    await this.bound;
    const send = async (code: number, down: 0 | 1) => {
      this.send(3, 10, code, down);
      await sleep(15);
    };
    for (const code of codes) await send(code, 1);
    for (const code of [...codes].reverse()) await send(code, 0);
  }
  close() {
    this.socket.end();
  }
}

async function keys(names: string[]) {
  const keyboard = new Keyboard();
  for (const name of names) {
    console.log(`> ${name}`);
    if (name.startsWith("text:")) for (const c of name.slice(5)) await keyboard.press(chord(c));
    else await keyboard.press(chord(name));
    await quiet();
    said();
  }
  keyboard.close();
}

const [command, ...args] = process.argv.slice(2);
if (command === "start")
  await start(resolve(args[0] ?? join(ROOT, "src-tauri/target/e2e/debug/kodare")));
else if (command === "keys") await keys(args);
else if (command === "hold") await new Keyboard().press([]);
else if (command === "said") said();
else if (command === "press") page("press", args[0]!);
else if (command === "walk") page("walk");
else if (command === "stop") stop();
else throw new Error("start [<kodare>] | keys <key>… | said | press <name> | walk | stop");
