// @vitest-environment node
// TASK-000047, TASK-000039 — the Flatpak and Snap rehearsal (.github/workflows/packages-rehearsal.yml) builds exactly as
// the release workflow does, so a green rehearsal says the release's never-run jobs work: the same actions at the same
// commits, the same Flathub image, the same builder settings, the same manifest step without the tag check. It runs by
// hand in the owner's repositories, names no secret and publishes nothing.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

type Step = {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  id?: string;
  name?: string;
};
type Job = {
  if?: string;
  needs?: string;
  environment?: string;
  permissions?: Record<string, string>;
  container?: unknown;
  strategy?: { matrix: unknown };
  steps: Step[];
};
type Workflow = {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
};

const text = read(".github/workflows/packages-rehearsal.yml");
const rehearsal = parse(text) as Workflow;
const release = parse(read(".github/workflows/release.yml")) as Workflow;
const job = (w: Workflow, id: string) => {
  const j = w.jobs[id];
  if (!j) throw new Error(`no job ${id}`);
  return j;
};
const uses = (j: Job) => j.steps.flatMap((s) => (s.uses ? [s.uses] : []));

describe("the Flatpak and Snap rehearsal (TASK-000047, TASK-000039)", () => {
  it("runs by hand in the owner's repositories, reads only the repository, names no secret", () => {
    expect(Object.keys(rehearsal.on)).toEqual(["workflow_dispatch"]);
    expect(rehearsal.permissions).toEqual({ contents: "read" });
    expect(text).not.toContain("secrets.");
    for (const [id, j] of Object.entries(rehearsal.jobs)) {
      expect(j.if, id).toBe("github.repository_owner == 'skoglind'");
      expect(j.environment, id).toBeUndefined();
      expect(j.permissions, id).toBeUndefined();
    }
    // Nothing is published: no release, no store upload, no push.
    expect(text).not.toMatch(/action-publish|gh release|git push|flatpak-repo\.sh import/);
  });

  it("builds the Flatpak as the release does", () => {
    expect(uses(job(rehearsal, "flatpak-sources"))).toEqual(uses(job(release, "flatpak-sources")));
    expect(job(rehearsal, "flatpak-sources").steps.map((s) => s.run ?? "")).toEqual(
      job(release, "flatpak-sources").steps.map((s) => s.run ?? ""),
    );
    const mine = job(rehearsal, "flatpak");
    const theirs = job(release, "flatpak");
    expect(mine.container).toEqual(theirs.container);
    expect(mine.strategy?.matrix).toEqual(theirs.strategy?.matrix);
    expect(uses(mine)).toEqual(uses(theirs));
    const builder = (j: Job) =>
      j.steps.find((s) => s.uses?.startsWith("flatpak/flatpak-github-actions/flatpak-builder@"))
        ?.with;
    expect(builder(mine)).toEqual(builder(theirs));
    // The manifest step is the release's without the tag check.
    const prepare = (j: Job) => j.steps.find((s) => s.run?.includes("local-manifest"))?.run ?? "";
    const releaseLines = prepare(theirs)
      .split("\n")
      .filter((l) => l.trim() && !/GITHUB_REF_NAME|^\s*\{ echo|^\s*#/.test(l));
    for (const line of releaseLines) expect(prepare(mine)).toContain(line.trim());
  });

  it("builds the snap as the release does", () => {
    const mine = job(rehearsal, "snap");
    const theirs = job(release, "snap");
    expect(mine.strategy?.matrix).toEqual(theirs.strategy?.matrix);
    const build = (j: Job) => j.steps.find((s) => s.uses?.startsWith("snapcore/action-build@"));
    expect(build(mine)?.uses).toBe(build(theirs)?.uses);
    expect(build(mine)?.with).toEqual(build(theirs)?.with);
    expect(mine.steps[0]).toEqual(theirs.steps[0]);
    // snapcraft builds a copy of the checkout without its history: both pin the version first, the same way.
    const pin = (j: Job) => j.steps.find((s) => s.run?.includes(">build/version-pin"));
    expect(pin(theirs)?.run).toContain("version=$(build/version.sh)");
    expect(pin(mine)).toEqual(pin(theirs));
    const at = (j: Job, step?: Step) => j.steps.indexOf(step as Step);
    expect(at(theirs, pin(theirs))).toBeLessThan(at(theirs, build(theirs)));
    expect(at(mine, pin(mine))).toBeLessThan(at(mine, build(mine)));
  });

  it("installs each and starts it on Xvfb with build/linux-smoke.sh", () => {
    const run = (id: string) =>
      job(rehearsal, id)
        .steps.map((s) => s.run ?? "")
        .join("\n");
    expect(run("flatpak-run")).toContain("flatpak install --user -y --noninteractive bundle/");
    expect(run("flatpak-run")).toContain(
      'build/linux-smoke.sh rehearse 45 flatpak run app.kodare.Kodare "$GITHUB_WORKSPACE"',
    );
    expect(run("snap")).toContain('sudo snap install --dangerous --classic "$SNAP_FILE"');
    expect(run("snap")).toContain(
      'build/linux-smoke.sh rehearse 45 /snap/bin/kodare "$GITHUB_WORKSPACE"',
    );
    const smoke = read("build/linux-smoke.sh");
    expect(smoke).toContain("dbus-run-session --");
    expect(smoke).toContain("::error::no Kodare window");
    expect(smoke).toContain("::error::Kodare started no terminal shell");
    // The project is trusted first (an untrusted one shows the terminal gate, no shell), on macOS too.
    for (const f of ["build/linux-smoke.sh", "build/macos-smoke.sh"])
      expect(read(f), f).toContain('>"$cfg/project-trust.json"');
    // Windows (TASK-000132): the same record, written by PowerShell.
    expect(read("build/windows-smoke.ps1")).toContain('(Join-Path $cfg "project-trust.json")');
  });
});
