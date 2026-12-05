// T-UI-03 (D-153) — the version YY.Q.BBBB: build/version.sh in throwaway git repositories, and what the Vite build
// makes of it (build/buildInfo.ts).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildInfo, scriptCommand } from "../build/buildInfo";

const root = join(import.meta.dirname, "..");
const OFFSET = 255; // build/version.sh's HISTORY_OFFSET
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "kodare-version-"));
  dirs.push(d);
  return d;
};
const git = (cwd: string, args: string[], extra: Record<string, string> = {}) =>
  execFileSync("git", args, {
    cwd,
    env: { ...env, ...extra },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const version = (cwd: string, ...args: string[]) =>
  execFileSync(...scriptCommand(join(cwd, "build", "version.sh"), args), {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
/** A commit with the given committer date (ISO 8601 with offset). */
const commit = (d: string, date: string) => {
  writeFileSync(join(d, "a.txt"), `${date}\n`);
  git(d, ["add", "."]);
  git(d, ["commit", "-q", "-m", date], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date });
};

/** A directory with the script and a package.json; a git repository with one commit unless `plain`. */
function project(plain = false): string {
  const d = tmp();
  mkdirSync(join(d, "build"));
  copyFileSync(join(root, "build", "version.sh"), join(d, "build", "version.sh"));
  writeFileSync(join(d, "package.json"), JSON.stringify({ version: "0.1.0" }));
  if (!plain) {
    git(d, ["init", "-q", "-b", "main"]);
    commit(d, "2026-11-28T10:00:00+01:00");
  }
  return d;
}

// Each case runs git and bash a few times; on Windows a process start costs far more (TASK-000132: 5 s were not enough).
const slow = { timeout: process.platform === "win32" ? 60_000 : 5_000 };

describe("build/version.sh (T-UI-03)", slow, () => {
  it("YY.Q.BBBB: the commit count plus the squashed history, four digits shown, semver without zeros", () => {
    const d = project();
    expect(version(d)).toBe(`26.4.${1 + OFFSET}`);
    expect(version(d, "display")).toBe(`26.4.0${1 + OFFSET}`);
    expect(version(d, "build")).toBe(`${1 + OFFSET}`);
    // Uncommitted changes do not change it; a commit adds one.
    writeFileSync(join(d, "a.txt"), "changed\n");
    expect(version(d, "build")).toBe(`${1 + OFFSET}`);
    commit(d, "2026-12-01T09:00:00+01:00");
    expect(version(d)).toBe(`26.4.${2 + OFFSET}`);
  });

  it("the quarter of the committer date in UTC", () => {
    const d = project();
    commit(d, "2027-01-01T00:30:00+01:00"); // 2026-12-31 23:30 UTC
    expect(version(d)).toMatch(/^26\.4\./);
    commit(d, "2027-04-01T00:00:00Z");
    expect(version(d)).toMatch(/^27\.2\./);
    commit(d, "2027-09-30T23:59:59Z");
    expect(version(d)).toMatch(/^27\.3\./);
    commit(d, "2027-10-01T00:00:00Z");
    expect(version(d)).toMatch(/^27\.4\./);
  });

  it("an exported tree carries the version in build/version-pin; past 9999 the number grows", () => {
    const d = project(true);
    expect(() => version(d)).toThrow();
    writeFileSync(join(d, "build", "version-pin"), "27.1.10000\n");
    expect(version(d)).toBe("27.1.10000");
    expect(version(d, "display")).toBe("27.1.10000");
    writeFileSync(join(d, "build", "version-pin"), "26.4.307\n");
    expect(version(d, "display")).toBe("26.4.0307");
    writeFileSync(join(d, "build", "version-pin"), "nonsense\n");
    expect(() => version(d)).toThrow();
    // An empty pin (what `build/version.sh >build/version-pin` leaves: the redirection comes first) is refused with
    // a message, not a silent exit (TASK-000047: the rehearsal's Flatpak job).
    writeFileSync(join(d, "build", "version-pin"), "");
    expect(() => version(d)).toThrow(/does not hold a version/);
  });

  it("refuses a shallow clone (the count would be wrong)", () => {
    const d = project();
    commit(d, "2026-12-01T09:00:00Z");
    const c = tmp();
    git(c, ["clone", "-q", "--depth", "1", `file://${d}`, "."]);
    mkdirSync(join(c, "build"), { recursive: true });
    copyFileSync(join(root, "build", "version.sh"), join(c, "build", "version.sh"));
    expect(() => version(c)).toThrow();
  });
});

describe("build/buildInfo.ts (T-UI-03)", slow, () => {
  const now = new Date("2026-11-28T10:00:00Z");

  it("a release build when KODARE_VERSION is the version, otherwise a development build", () => {
    const d = project();
    const v = `26.4.${1 + OFFSET}`;
    const dev = buildInfo({ cwd: d, env: {}, now });
    expect(dev).toMatchObject({
      version: v,
      display: `26.4.0${1 + OFFSET}`,
      build: 1 + OFFSET,
      release: false,
      dirty: false,
    });
    expect(dev.commit).toBe(git(d, ["rev-parse", "--short", "HEAD"]));
    expect(dev.date).toBe("2026-11-28T10:00:00.000Z");
    writeFileSync(join(d, "a.txt"), "changed\n");
    expect(buildInfo({ cwd: d, env: { KODARE_VERSION: v }, now })).toMatchObject({
      release: true,
      dirty: true,
    });
    expect(buildInfo({ cwd: d, env: { KODARE_VERSION: "1.2.3" }, now }).release).toBe(false);
  });

  it("without git or a pin: the placeholder version of package.json, build 0, never a release", () => {
    const d = project(true);
    expect(buildInfo({ cwd: d, env: { KODARE_VERSION: "0.1.0" }, now })).toMatchObject({
      version: "0.1.0",
      display: "0.1.0",
      build: 0,
      release: false,
      commit: null,
      dirty: false,
    });
  });

  it("this repository: the version has the YY.Q.BBBB form", () => {
    const info = buildInfo({ cwd: root, env: {}, now });
    expect(info.display).toMatch(/^\d\d\.[1-4]\.\d{4,}$/);
    expect(info.version).toBe(info.display.replace(/\.0+(?=\d)/g, "."));
    expect(readFileSync(join(root, "build", "version.sh"), "utf8")).toContain(
      `HISTORY_OFFSET=${OFFSET}`,
    );
  });
});

describe("build/buildInfo.ts on Windows (TASK-000132)", () => {
  it("runs version.sh itself on Linux and macOS, through Git for Windows' bash on Windows", () => {
    expect(scriptCommand("/r/build/version.sh", ["display"], "linux")).toEqual([
      "/r/build/version.sh",
      ["display"],
    ]);
    const [file, args] = scriptCommand("C:\\r\\build\\version.sh", ["display"], "win32");
    expect(file).toMatch(/bash(\.exe)?$/);
    expect(args).toEqual(["C:\\r\\build\\version.sh", "display"]);
  });
});
