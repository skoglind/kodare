// @vitest-environment node
// build/publish-export.sh between two small repositories. It is private (build/publish-exclude.txt): tried where it is.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { root } from "./helpers/repo";

const script = join(root, "build/publish-export.sh");
const tools = spawnSync("gitleaks", ["version"]).status === 0;

describe.skipIf(!existsSync(script) || !tools)("build/publish-export.sh", () => {
  let dir: string;
  const env = () => ({
    PATH: process.env.PATH,
    HOME: join(dir, "home"),
    GIT_CONFIG_NOSYSTEM: "1",
    TMPDIR: dir,
    KODARE_PUBLIC_REPOSITORY: join(dir, "public"),
  });
  const git = (repo: string, ...args: string[]) =>
    execFileSync("git", args, { cwd: join(dir, repo), env: env(), encoding: "utf8" }).trim();
  const commit = (repo: string, file: string, text: string) => {
    writeFileSync(join(dir, repo, file), text);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", file);
    return git(repo, "rev-parse", "HEAD");
  };
  const exported = () => {
    rmSync(join(dir, "out"), { recursive: true, force: true });
    const r = spawnSync(join(dir, "private/build/publish-export.sh"), [join(dir, "out")], {
      env: env(),
      encoding: "utf8",
    });
    return { status: r.status, said: r.stdout + r.stderr };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kodare-export-"));
    mkdirSync(join(dir, "home"));
    writeFileSync(
      join(dir, "home/.gitconfig"),
      "[user]\n\tname = Someone\n\temail = me@example.com\n[init]\n\tdefaultBranch = main\n",
    );
    for (const repo of ["public", "private/build"]) mkdirSync(join(dir, repo), { recursive: true });
    git("public", "init", "-q");
    git("private", "init", "-q");
    for (const f of ["publish-export.sh", "version.sh"])
      copyFileSync(join(root, "build", f), join(dir, "private/build", f));
    const list = (name: string, text: string) =>
      writeFileSync(join(dir, "private/build", name), text);
    list("publish-exclude.txt", "notes/**\nbuild/publish-*\n");
    list(
      "publish-deny.txt",
      "deny forbidden-name\nallow-email [^@]+@example\\.com\nallow-home u\nidentity-email me@example\\.com\n",
    );
    mkdirSync(join(dir, "private/notes"));
    writeFileSync(join(dir, "private/notes/plan.md"), "ours");
    const head = commit("public", "README.md", "the last export");
    commit("private", "build/publish-public-head", `${head}\n`);
    commit("private", "README.md", "the next export");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("exports while public main is where it was last taken home, and leaves the private files behind", () => {
    const r = exported();
    expect(r.said).toContain("checks passed");
    expect(r.status).toBe(0);
    expect(existsSync(join(dir, "out/README.md"))).toBe(true);
    expect(existsSync(join(dir, "out/notes"))).toBe(false);
    expect(existsSync(join(dir, "out/build/publish-public-head"))).toBe(false);
  });

  it("stops when public main has a commit that was not taken home, and goes on once it has been", () => {
    const head = commit("public", "bug_report.yml", "a better form, made on the web");
    const r = exported();
    expect(r.status).not.toBe(0);
    expect(r.said).toContain(`Public main is at ${head}`);
    expect(existsSync(join(dir, "out"))).toBe(false);

    commit("private", "build/publish-public-head", `${head}\n`);
    expect(exported().status).toBe(0);
  });

  it("stops when it cannot see the public repository", () => {
    rmSync(join(dir, "public"), { recursive: true });
    const r = exported();
    expect(r.status).not.toBe(0);
    expect(r.said).toContain("cannot read main of");
  });

  it("stops at a denied word", () => {
    commit("private", "about.md", "made at Forbidden-Name");
    const r = exported();
    expect(r.status).not.toBe(0);
    expect(r.said).toContain("a denied word");
  });
});
