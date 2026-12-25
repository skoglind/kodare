// What the app knows about its own build, passed to the page as `__APP_BUILD__` by vite.config.ts.
// A build without KODARE_VERSION (`tauri dev`, the E2E build, a plain `npm run tauri build`) is a
// development build, shown with "-dev".
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

interface BuildInfo {
  /** Semver, e.g. "26.4.307". */
  version: string;
  /** The build number with four digits, e.g. "26.4.0307". */
  display: string;
  /** Commits since the project's start; 0 without git. */
  build: number;
  /** KODARE_VERSION is this version. */
  release: boolean;
  /** Short; null without git. */
  commit: string | null;
  /** Tracked files differed from that commit. */
  dirty: boolean;
  /** ISO 8601, UTC. */
  date: string;
}

/**
 * Windows cannot start a script: it runs through Git for Windows' bash, found from `git
 * --exec-path` (`<Git>/mingw64/libexec/git-core`), never `bash` from the PATH, which may be WSL's
 * launcher.
 */
export function scriptCommand(
  script: string,
  args: string[],
  platform: string = process.platform,
): [string, string[]] {
  if (platform !== "win32") return [script, args];
  let bash = "bash";
  try {
    const exec = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
    const found = resolve(exec, "..", "..", "..", "bin", "bash.exe");
    if (existsSync(found)) bash = found;
  } catch {
    // No git: the version falls back to the placeholder anyway.
  }
  return [bash, [script, ...args]];
}

function run(cwd: string, file: string, args: string[]): string | null {
  try {
    return execFileSync(file, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function buildInfo({
  cwd = process.cwd(),
  env = process.env,
  now = new Date(),
}: { cwd?: string; env?: Record<string, string | undefined>; now?: Date } = {}): BuildInfo {
  const script = join(cwd, "build", "version.sh");
  const versionSh = (args: string[]) => run(cwd, ...scriptCommand(script, args));
  const version = versionSh([]);
  const display = versionSh(["display"]);
  const build = Number(versionSh(["build"]));
  const commit = run(cwd, "git", ["rev-parse", "--short", "HEAD"]);
  const changes =
    commit === null ? null : run(cwd, "git", ["status", "--porcelain", "--untracked-files=no"]);
  const dirty = changes !== null && changes !== "";
  const common = { commit, dirty, date: now.toISOString() };
  if (version === null || display === null || !Number.isInteger(build)) {
    // No git history (a source archive, a shallow clone): the committed placeholder version, never
    // a release build.
    const { version: placeholder } = JSON.parse(
      readFileSync(join(cwd, "package.json"), "utf8"),
    ) as {
      version: string;
    };
    return { version: placeholder, display: placeholder, build: 0, release: false, ...common };
  }
  return { version, display, build, release: env.KODARE_VERSION === version, ...common };
}
