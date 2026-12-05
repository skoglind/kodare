// @vitest-environment node
// TASK-000047 (T-PUB-07h) — Kodare's own Flatpak repository: the release workflow's flatpak-sources, flatpak and
// flatpak-repo jobs, build/flatpak-repo.sh's files and manifest rewrite, and the manifest's sandbox permissions
// (TASK-000045/046). The import and the signature check need flatpak, ostree and a key; they were run by hand against
// throw-away bundles and keys (the task's report), here only what bash alone can show.
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const script = join(root, "build", "flatpak-repo.sh");

type Step = {
  uses?: string;
  run?: string;
  name?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
};
type Job = {
  if?: string;
  needs?: string | string[];
  environment?: string;
  "runs-on": string;
  container?: { image: string; options?: string };
  strategy?: { matrix: { include?: { runner: string; arch: string }[] } };
  concurrency?: { group: string };
  steps: Step[];
};
const jobs = (parse(read(".github/workflows/release.yml")) as { jobs: Record<string, Job> }).jobs;
const job = (id: string) => {
  const j = jobs[id];
  if (!j) throw new Error(`release.yml has no job ${id}`);
  return j;
};

type Module = { name: string; sources: (string | Record<string, unknown>)[] };
type Manifest = {
  id: string;
  "runtime-version": string;
  "finish-args": string[];
  modules: Module[];
};
const manifest = parse(read("flatpak/app.kodare.Kodare.yml")) as Manifest;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "kodare-flatpak-"));
  dirs.push(d);
  return d;
};
const run = (...args: string[]) => spawnSync(script, args, { encoding: "utf8" });

describe("the release workflow's Flatpak jobs (TASK-000047)", () => {
  const gate =
    "github.repository == 'skoglind/kodare' && startsWith(github.ref_name, 'v') && vars.FLATPAK_PUBLISH == 'true'";

  it("are off until FLATPAK_PUBLISH is true, run for v* tags only, after the build, in order", () => {
    for (const id of ["flatpak-sources", "flatpak", "flatpak-repo"])
      expect(job(id).if, id).toBe(gate);
    expect(job("flatpak-sources").needs).toBe("build");
    expect(job("flatpak").needs).toBe("flatpak-sources");
    expect(job("flatpak-repo").needs).toBe("flatpak");
  });

  it("only flatpak-repo reads secrets, in the environment `release`; the builds have none", () => {
    for (const id of ["flatpak-sources", "flatpak"]) {
      expect(JSON.stringify(job(id)), id).not.toContain("secrets.");
      expect(job(id).environment, id).toBeUndefined();
    }
    expect(job("flatpak-repo").environment).toBe("release");
    expect(job("flatpak-repo").concurrency?.group).toBe("flatpak-repo");
  });

  it("builds the tagged checkout for both architectures in Flathub's image of the manifest's GNOME runtime", () => {
    const flatpak = job("flatpak");
    expect(flatpak.strategy?.matrix.include).toEqual([
      { arch: "x86_64", runner: "ubuntu-24.04" },
      { arch: "aarch64", runner: "ubuntu-24.04-arm" },
    ]);
    expect(flatpak.container?.image).toMatch(
      new RegExp(
        `^ghcr\\.io/flathub-infra/flatpak-github-actions:gnome-${manifest["runtime-version"]}@sha256:[0-9a-f]{64}$`,
      ),
    );
    expect(flatpak.container?.options).toMatch(/^--privileged /);
    // Room on the x86_64 runner's disk: only the toolkits mounted under /runner-unused are emptied, first.
    for (const m of (flatpak.container?.options ?? "").matchAll(/-v (\S+):(\S+)/g))
      expect(m[2], m[1]).toMatch(/^\/runner-unused\/\w+$/);
    expect(flatpak.steps[0]?.run).toContain(
      "find /runner-unused -mindepth 2 -maxdepth 2 -exec rm -rf {} +",
    );
    const prepare = flatpak.steps.find((s) => s.run?.includes("local-manifest"));
    // Computed before the pin is written: `build/version.sh >build/version-pin` creates the empty pin first.
    expect(prepare?.run).not.toContain("build/version.sh >build/version-pin");
    expect(prepare?.run).toContain("version=$(build/version.sh)");
    expect(prepare?.run).toContain('test "v$version" = "$GITHUB_REF_NAME"');
    expect(prepare?.run).toContain("printf '%s\\n' \"$version\" >build/version-pin");
    expect(prepare?.run).toContain(
      "build/flatpak-repo.sh local-manifest flatpak/app.kodare.Kodare.yml flatpak/app.kodare.Kodare.ci.yml",
    );
    const builder = flatpak.steps.find((s) =>
      s.uses?.startsWith("flatpak/flatpak-github-actions/flatpak-builder@"),
    );
    expect(builder?.with).toMatchObject({
      "manifest-path": "flatpak/app.kodare.Kodare.ci.yml",
      arch: "${{ matrix.arch }}",
      branch: "stable",
      bundle: "kodare-${{ matrix.arch }}.flatpak",
      "artifact-name": "flatpak-${{ matrix.arch }}",
      cache: "false",
      "restore-cache": "false",
      "save-cache": "false",
    });
    // The build folders are outside the checkout the manifest's dir source copies.
    for (const k of ["build-dir", "state-dir", "repo-dir"])
      expect(String(builder?.with?.[k]), k).toMatch(/^\/tmp\//);
    const sources = job("flatpak-sources").steps.map((s) => s.run ?? "");
    expect(sources).toContain("flatpak/generate-sources.sh");
  });

  it("signs with the release key, forgets the passphrase, checks against the key alone, then pushes", () => {
    const steps = job("flatpak-repo").steps;
    const at = (pred: (s: Step) => boolean) => steps.findIndex(pred);
    const key = at((s) => s.run === "build/signing-key.sh import");
    const site = at((s) => s.with?.path === "site");
    const imported = at((s) => s.run?.startsWith("build/flatpak-repo.sh import ") ?? false);
    const forget = at((s) => s.run === 'rm -f "$RUNNER_TEMP/rpm-passphrase"');
    const checked = at((s) => s.run?.includes("build/flatpak-repo.sh check ") ?? false);
    const push = at((s) => s.run?.includes("git push origin") ?? false);
    expect(key).toBeGreaterThan(0);
    expect(site).toBeGreaterThan(key);
    expect(imported).toBeGreaterThan(site);
    expect(forget).toBeGreaterThan(imported);
    expect(steps[forget]?.if).toBe("always()");
    expect(checked).toBeGreaterThan(forget);
    expect(push).toBeGreaterThan(checked);
    expect(steps[imported]?.run).toBe(
      "build/flatpak-repo.sh import site/public/flatpak/repo bundles/kodare-x86_64.flatpak bundles/kodare-aarch64.flatpak",
    );
    const check = steps[checked]?.run ?? "";
    expect(check).toContain('gpg --batch --export "$RELEASE_SIGNER_FINGERPRINT"');
    expect(check).toContain(
      'build/flatpak-repo.sh files https://kodare.app/flatpak/repo/ "$RUNNER_TEMP/kodare-release.gpg" site/public/flatpak',
    );
    expect(check).toMatch(
      /app\/app\.kodare\.Kodare\/x86_64\/stable app\/app\.kodare\.Kodare\/aarch64\/stable/,
    );
    expect(check).toContain("-size +25M");
    expect(steps[push]?.["working-directory"]).toBe("site");
    expect(steps[push]?.run).toContain("git add public/flatpak\n");
  });
});

// The script runs on Linux only (the release workflow's runner, GNU tools); a macOS runner skips it (TASK-000023).
describe.skipIf(process.platform !== "linux")("build/flatpak-repo.sh", () => {
  it("files: the remote and the app, with the binary key embedded as one base64 line", () => {
    const d = temp();
    const key = Buffer.from([0x99, 0x01, 0x0d, 0x04, 0x65, 0x66, 0x67]);
    writeFileSync(join(d, "key.gpg"), key);
    const r = run("files", "https://kodare.app/flatpak/repo/", join(d, "key.gpg"), join(d, "out"));
    expect(r.status, r.stderr).toBe(0);
    const repo = readFileSync(join(d, "out/kodare.flatpakrepo"), "utf8");
    const ref = readFileSync(join(d, "out/kodare.flatpakref"), "utf8");
    const b64 = key.toString("base64");
    expect(repo).toMatch(/^\[Flatpak Repo\]\n/);
    expect(repo).toContain("\nUrl=https://kodare.app/flatpak/repo/\n");
    expect(repo).toContain(`\nGPGKey=${b64}\n`);
    expect(ref).toMatch(/^\[Flatpak Ref\]\n/);
    for (const line of [
      `Name=${manifest.id}`,
      "Branch=stable",
      "Url=https://kodare.app/flatpak/repo/",
      "SuggestRemoteName=kodare",
      "RuntimeRepo=https://dl.flathub.org/repo/flathub.flatpakrepo",
      "IsRuntime=false",
      `GPGKey=${b64}`,
    ])
      expect(ref).toContain(`\n${line}\n`);
  });

  it("files: refuses an armoured key and a repository that is not https:// with a trailing slash", () => {
    const d = temp();
    writeFileSync(join(d, "key.asc"), "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nabc\n");
    writeFileSync(join(d, "key.gpg"), Buffer.from([0x99, 0x01]));
    const out = join(d, "out");
    expect(run("files", "https://kodare.app/flatpak/repo/", join(d, "key.asc"), out).status).toBe(
      1,
    );
    expect(run("files", "http://kodare.app/flatpak/repo/", join(d, "key.gpg"), out).status).toBe(1);
    expect(run("files", "https://kodare.app/flatpak/repo", join(d, "key.gpg"), out).status).toBe(1);
    expect(existsSync(join(out, "kodare.flatpakref"))).toBe(false);
  });

  it("local-manifest: Kodare's git source becomes the checkout; everything else stays", () => {
    const d = temp();
    const src = join(d, "app.kodare.Kodare.yml");
    copyFileSync(join(root, "flatpak/app.kodare.Kodare.yml"), src);
    const r = run("local-manifest", src, join(d, "ci.yml"));
    expect(r.status, r.stderr).toBe(0);
    const ci = parse(readFileSync(join(d, "ci.yml"), "utf8")) as Manifest;
    const kodare = (m: Manifest) => m.modules.find((x) => x.name === "kodare");
    const before = kodare(manifest)?.sources ?? [];
    const after = kodare(ci)?.sources ?? [];
    const at = before.findIndex(
      (s) =>
        typeof s === "object" &&
        s.type === "git" &&
        s.url === "https://github.com/skoglind/kodare.git",
    );
    expect(at).toBeGreaterThanOrEqual(0);
    expect(after[at]).toEqual({
      type: "dir",
      path: "..",
      skip: [".flatpak-builder", "flatpak_app", "repo", "node_modules", "dist", "src-tauri/target"],
    });
    expect(after.filter((_, i) => i !== at)).toEqual(before.filter((_, i) => i !== at));
    expect({ ...ci, modules: [] }).toEqual({ ...manifest, modules: [] });
  });

  it("local-manifest: fails without exactly one such source, and outside the manifest's folder", () => {
    const d = temp();
    writeFileSync(
      join(d, "m.yml"),
      "modules:\n  - name: x\n    sources:\n      - type: git\n        url: https://example.org/x.git\n",
    );
    expect(run("local-manifest", join(d, "m.yml"), join(d, "out.yml")).status).toBe(1);
    expect(existsSync(join(d, "out.yml"))).toBe(false);
    const other = temp();
    copyFileSync(join(root, "flatpak/app.kodare.Kodare.yml"), join(d, "k.yml"));
    expect(run("local-manifest", join(d, "k.yml"), join(other, "out.yml")).status).toBe(1);
  });
});

describe("the manifest's sandbox permissions (TASK-000045, TASK-000046)", () => {
  const args = manifest["finish-args"];

  it("shares the runtime folders Kodare's Rust code tightens, and nothing of the system", () => {
    // kodare_core::xdg::FLATPAK_RUNTIME_SHARES names the same folders.
    const shares = (
      /FLATPAK_RUNTIME_SHARES: \[&str; \d+\] = \[([^\]]*)\]/.exec(
        read("src-tauri/crates/kodare-core/src/xdg.rs"),
      )?.[1] ?? ""
    )
      .split(",")
      .map((s) => s.trim().replace(/"/g, ""))
      .filter(Boolean);
    expect(shares).toEqual(["kodare", "kodare-backups"]);
    expect(args.filter((a) => a.startsWith("--filesystem=xdg-run/"))).toEqual(
      shares.map((s) => `--filesystem=xdg-run/${s}:create`),
    );
    expect(args).toContain("--filesystem=home");
    // The session end goes through the Inhibit portal, never logind on the system bus.
    for (const a of args) expect(a).not.toMatch(/system-bus|system-talk-name|filesystem=host/);
  });

  it("the README describes the Flatpak's install and its limits", () => {
    const readme = read("README.md");
    expect(readme).toContain("\n### Flatpak\n");
    expect(readme).toContain(
      "\nflatpak install --user https://kodare.app/flatpak/kodare.flatpakref\n",
    );
    expect(readme).toContain(
      "\nflatpak remote-add --user --if-not-exists kodare https://kodare.app/flatpak/kodare.flatpakrepo\n",
    );
    expect(readme).toContain("flatpak override --user --filesystem=");
  });
});
