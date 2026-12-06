// @vitest-environment node
// T-INV-28 (SEC-03, D-199) — the AppImage's own WebKitGTK: build/webkitgtk-check.sh compares it with Ubuntu 22.04's,
// the release build prints it, a daily job checks the released AppImage, and SECURITY.md states the rule.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const script = join(root, "build", "webkitgtk-check.sh");

/** Runs the script with both versions given (no AppImage and no apt needed). */
const check = (...args: string[]) => {
  const env = { ...process.env };
  delete env.GITHUB_STEP_SUMMARY;
  const r = spawnSync(script, args, { encoding: "utf8", env });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

// Linux release tooling (bash, ELF files, symbolic links): not run on Windows (TASK-000132).
const linuxTools = describe.skipIf(process.platform === "win32");

linuxTools("build/webkitgtk-check.sh", () => {
  it("is quiet when the bundled WebKitGTK is Ubuntu 22.04's or newer", () => {
    for (const bundled of ["2.50.4", "2.50.10", "2.52.0"]) {
      const r = check(
        "--fail-if-older",
        "--bundled",
        bundled,
        "--ubuntu",
        "2.50.4-0ubuntu0.22.04.1",
      );
      expect(r.status, bundled).toBe(0);
      expect(r.out).toContain("up to date");
      expect(r.out).not.toContain("::warning");
    }
  });

  it("warns when it is older, and fails with --fail-if-older", () => {
    const args = ["--bundled", "2.50.4", "--ubuntu", "2.50.6-0ubuntu0.22.04.1"];
    const warn = check(...args);
    expect(warn.status).toBe(0);
    expect(warn.out).toContain("the AppImage bundles 2.50.4; Ubuntu 22.04 has 2.50.6");
    expect(warn.out).toMatch(/^::warning title=AppImage WebKitGTK::.*within 7 days/m);
    // Versions compare as numbers, not as text (2.50.10 is newer than 2.50.9).
    expect(check("--fail-if-older", "--bundled", "2.50.9", "--ubuntu", "2.50.10").status).toBe(1);
    expect(check("--fail-if-older", ...args).status).toBe(1);
  });

  it("compares upstream versions: Ubuntu's epoch and revision are ignored", () => {
    const r = check(
      "--fail-if-older",
      "--bundled",
      "2.50.4",
      "--ubuntu",
      "1:2.50.4-0ubuntu0.22.04.2",
    );
    expect(r.status).toBe(0);
  });

  it("refuses what it cannot read", () => {
    expect(check().status).toBe(2);
    expect(check("--bundled", "x.y", "--ubuntu", "2.50.4").status).toBe(2);
    expect(check("--ubuntu", "2.50.4", "/nonexistent.AppImage").status).toBe(2);
  });

  it("reads the bundled version from JavaScriptCore and Ubuntu's from apt", () => {
    const text = read("build/webkitgtk-check.sh");
    expect(text).toContain("jsc_get_major_version()");
    expect(text).toContain("--appimage-extract");
    expect(text).toContain("apt-cache policy libjavascriptcoregtk-4.1-0");
  });
});

type Step = { name?: string; uses?: string; run?: string; if?: string };
type Job = {
  if?: string;
  "runs-on": string;
  container?: { image: string };
  steps: Step[];
};
const jobs = (file: string) =>
  (parse(read(`.github/workflows/${file}`)) as { jobs: Record<string, Job> }).jobs;

describe("the release build and the daily check run it", () => {
  const build = jobs("release.yml").build;
  const daily = jobs("audit.yml")["appimage-webkitgtk"];

  it("the release build prints the AppImage's WebKitGTK after the glibc floor (python3 installed)", () => {
    const steps = build?.steps ?? [];
    const floor = steps.findIndex((s) => s.run?.includes("build/glibc-floor.sh"));
    const webkit = steps.findIndex((s) => s.run?.includes("build/webkitgtk-check.sh"));
    expect(webkit).toBeGreaterThan(floor);
    expect(steps[webkit]?.run?.trim()).toBe(
      'build/webkitgtk-check.sh "release-assets/kodare-$(uname -m).AppImage"',
    );
    expect(steps[0]?.run).toMatch(/apt-get install -y [^]*\bpython3\b/);
  });

  it("the daily check runs on the schedule and by hand only, in the release build's container", () => {
    expect(daily).toBeDefined();
    expect(daily?.if).toContain("github.repository == 'skoglind/kodare'");
    expect(daily?.if).toContain("github.event_name == 'schedule'");
    expect(daily?.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(daily?.if).not.toContain("pull_request");
    expect(daily?.container?.image).toBe(build?.container?.image);
    const on = (parse(read(".github/workflows/audit.yml")) as { on: Record<string, unknown> }).on;
    expect(Object.keys(on)).toEqual(expect.arrayContaining(["schedule", "workflow_dispatch"]));
  });

  it("checks the latest release's checksummed AppImage, failing when it is older or the release is over a month old", () => {
    const runs = (daily?.steps ?? []).map((s) => s.run ?? "").join("\n");
    expect(runs).toContain("releases/latest/download/$f");
    expect(runs).toContain("sha256sum -c");
    expect(runs).toContain(
      "build/webkitgtk-check.sh --fail-if-older latest/kodare-x86_64.AppImage",
    );
    expect(runs).toMatch(/if \[ "\$days" -gt 31 \]; then[^]*exit 1/);
  });
});

describe("the rule is published", () => {
  it("SECURITY.md states 7 days after an Ubuntu 22.04 WebKitGTK security update, and at least monthly", () => {
    const security = read("SECURITY.md");
    expect(security).toMatch(/\*\*The AppImage's WebKitGTK\.\*\*[^]*within\s+\*\*7 days\*\*/);
    expect(security).toMatch(/at least\s+\*\*monthly\*\*/);
    expect(security).toContain("build/webkitgtk-check.sh");
  });
});
