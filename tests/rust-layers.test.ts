// @vitest-environment node
// The layers of the app crate and the terminals' crate below it: the system layer uses nothing above itself, and what a feature gives the others is not
// in its commands. Inline tests follow the same rules.
import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { expect, it } from "vitest";
import { root, rustFiles, shipped } from "./helpers/repo";

const TAURI = join(root, "src-tauri");
const src = join(TAURI, "src");
const terminals = join(TAURI, "crates/kodare-terminals/src");

/** Below `dir`, with their paths from it. */
const below = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((path) => path.split(sep).join("/"))
    .filter((path) => path.endsWith(".rs"));
const code = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");

/** Modules that touch the system, and the small ones they need. Every other module of lib.rs is a feature. */
const SYSTEM = [
  ...["platform", "fs", "proc", "secrets", "diagnostics"],
  ...["identity", "install_kind", "private_folder"],
];

const EXCEPTIONS: Readonly<Record<string, string>> = {
  "github_repos.rs -> files::commands": "the search for repositories skips what the Explorer hides",
};

/** The app has the modules of the terminals' crate under the same names. */
const modules = [
  ...new Set(
    [src, terminals].flatMap((dir) =>
      [...code(dir, "lib.rs").matchAll(/^(?:pub )?mod (\w+);/gm)].map((m) => m[1]!),
    ),
  ),
];

const uses = [src, terminals].flatMap((dir) =>
  below(dir)
    .filter((path) => !/^(lib|main)\.rs$|^bin\//.test(path))
    .flatMap((path) => {
      const text = code(dir, path).replace(/^\s*\/\/.*$/gm, "");
      return [...text.matchAll(/\bcrate::(\w+)(::commands\b)?/g)]
        .filter((m) => modules.includes(m[1]!))
        .map((m) => ({ path, from: /^\w+/.exec(path)![0], to: m[1]!, item: m[1]! + (m[2] ?? "") }));
    }),
);

function allowed({ path, from, to, item }: (typeof uses)[number]): boolean {
  if (from === to) return true;
  if (SYSTEM.includes(from)) return SYSTEM.includes(to);
  // cli puts the features together for lib.rs.
  return to !== "cli" && (item === to || path.endsWith("/commands.rs"));
}

it("the system layer uses no feature, and features use no other feature's commands", () => {
  expect(modules).toEqual(expect.arrayContaining(SYSTEM));
  const refused = uses.filter((u) => !allowed(u)).map(({ path, item }) => `${path} -> ${item}`);
  expect([...new Set(refused)].sort()).toEqual(Object.keys(EXCEPTIONS));
});

it("tasks and decisions share what records holds, and neither uses the other", () => {
  const core = join(TAURI, "crates/kodare-core/src");
  const using = (module: string, others: RegExp) =>
    below(core)
      .filter((path) => path === `${module}.rs` || path.startsWith(`${module}/`))
      .filter((path) => others.test(shipped(code(core, path))));
  expect(using("tasks", /\bdecisions::/), "put what both need in records/").toEqual([]);
  // The app's own parts of the two, the same way.
  for (const path of ["tasks/mod.rs", "records/mod.rs", "records/keeper.rs"])
    expect(shipped(code(src, path))).not.toMatch(/\bcrate::decisions\b/);
  expect(using("decisions", /\btasks::/), "put what both need in records/").toEqual([]);
  expect(using("records", /\b(?:tasks|decisions)::/)).toEqual([]);
});

/** std's and tokio's commands, a PTY's, and the calls below them. */
const STARTS =
  /\bprocess::(?:Command|\{[^}]*\bCommand\b)|\bprocess(?:::\{?self)? as\b|\btokio::process\b|\bCommandBuilder\b|\blibc::(?:fork|vfork|exec\w+|posix_spawnp?|system|popen)\b|\b(?:CreateProcess|ShellExecute|WinExec)\w*/;

const STARTERS: Readonly<Record<string, string>> = {
  "crates/kodare-core/src/platform/os.rs":
    "the module's own part per system: the group and the job",
  "crates/kodare-core/src/process.rs": "the module",
  "crates/kodare-terminals/src/pty/session.rs": "the terminals' own spawn, on a PTY",
  "crates/kodare-terminals/src/pty/session_scoped.rs":
    "the same, in a systemd scope of the terminal's own",
  "crates/kodare-testkit/src/bus.rs": "a dev-dependency, in no program",
  "crates/kodare-testkit/src/lib.rs": "a dev-dependency, in no program",
  "src/platform/windows/desktop.rs": "ShellExecuteExW hands a checked address to the shell",
};

/** From src-tauri/. */
const filesWith = (pattern: RegExp) =>
  rustFiles()
    .map((path) => path.replace("src-tauri/", ""))
    .filter((path) => !/^crates\/[\w-]+\/(?!src\/)/.test(path))
    .filter((path) => pattern.test(shipped(code(TAURI, path))))
    .sort();

it("only kodare_core::process starts programs", () => {
  expect(filesWith(STARTS)).toEqual(Object.keys(STARTERS));
});

/**
 * They follow a link, wait for a FIFO's writer and have no limit. (`fs::read::` is the app's module for project
 * files.)
 */
const RAW_READS = /\bfs::read(?:_to_string)?\(|\bfs::\{[^}]*\bread(?:_to_string)?\b|\bFile::open\(/;

const RAW_READERS: Readonly<Record<string, string>> = {
  "crates/kodare-core/src/activity.rs": "/dev/urandom",
  "crates/kodare-core/src/persist.rs": "opens a folder, to flush it",
  "crates/kodare-core/src/platform/load.rs": "/proc",
  "crates/kodare-core/src/platform/process.rs": "/proc",
  "crates/kodare-repack/src/lib.rs": "a build tool, in no package",
  "crates/kodare-terminals/src/platform/terminal_scope.rs": "/proc and /sys/fs/cgroup",
  "crates/kodare-testkit/src/lib.rs": "a dev-dependency, in no program",
  "src/platform/system.rs": "/proc and /etc/os-release",
};

it("files are read by path in kodare_core::files, bounded and without waiting", () => {
  expect(filesWith(RAW_READS)).toEqual(Object.keys(RAW_READERS));
});

/** A relative value would count. (`absolute_var("HOME")` is the module's.) */
const RAW_FOLDER_VAR =
  /\bvar(?:_os)?\(\s*"(?:HOME|USERPROFILE|TMPDIR|APPIMAGE|APPDIR|XDG_\w+_(?:HOME|DIR))"/;

it("the variables that name folders are read in kodare_core::xdg, only absolute", () => {
  expect(filesWith(RAW_FOLDER_VAR), "use kodare_core::xdg").toEqual([]);
});

/** Who asks the session bus without a time limit, and why. */
const WITHOUT_LIMIT: Readonly<Record<string, string>> = {
  "platform/instance.rs": "the user decides how long to wait for the other Kodare",
  "platform/portal.rs": "listens on a thread of its own for as long as Kodare runs",
  "platform/screenshot.rs": "ends its wait by closing the connection: the user may be asked first",
};

it("a call on the session bus has a time limit", () => {
  const without = [src, terminals].flatMap((dir) =>
    below(dir)
      .filter((path) => !path.endsWith("platform/session_bus.rs"))
      .filter((path) => /\b(?:Connection|Builder)::session\(\)/.test(code(dir, path))),
  );
  expect(without.sort()).toEqual(Object.keys(WITHOUT_LIMIT));
});

/** Not named in the list, with the reason. */
const ENDS_OTHERWISE: Readonly<Record<string, string>> = {
  listeners: "the type the others use",
  side_page: "a part of the side windows' hubs",
};

it("each module that keeps a page's channel lets go of it when the page is gone", () => {
  const kept = below(src)
    .filter((path) => /\bOption<Channel<|: (?:\w+::)*Listeners</.test(shipped(code(src, path))))
    .map((path) => path.replace(/(?:\/mod)?\.rs$/, "").replaceAll("/", "::"));
  expect(kept.length).toBeGreaterThan(8);
  const list = /const PAGE_GONE[^]*?\n\]\);/.exec(code(src, "lib.rs"))![0];
  const forgotten = kept.filter(
    (module) => !list.includes(`${module}::`) && !(module in ENDS_OTHERWISE),
  );
  expect(forgotten, "name it in PAGE_GONE in src-tauri/src/lib.rs").toEqual([]);
});

it("a server is asked from these files only", () => {
  // The page itself may not use the network (`config-window.test.ts`).
  const asks = /\breqwest::(?!Url\b)|\bTcpStream\b|\bUdpSocket\b|find_on_path\("gh"\)/;
  const askers = rustFiles()
    .filter((path) => !/\/tests\//.test(path))
    .filter((path) => asks.test(shipped(readFileSync(join(root, path), "utf8"))));
  expect(askers.sort()).toEqual([
    "src-tauri/crates/kodare-terminals/src/agent/opencode/http.rs", // only this computer
    "src-tauri/src/github/run.rs",
    "src-tauri/src/jira/client.rs",
    "src-tauri/src/news/fetch.rs",
  ]);
});
