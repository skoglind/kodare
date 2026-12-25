// @vitest-environment node
// The Windows workflow jobs and scripts as text: they cannot be run here.
import { describe, expect, it } from "vitest";
import { read, runsOf, workflow } from "./helpers/repo";

describe("Windows", () => {
  const flow = workflow("windows.yml");
  const job = (id: string) => {
    const j = flow.jobs[id];
    if (!j) throw new Error(`windows.yml has no job ${id}`);
    return j;
  };

  it("the jobs that build from any ref hold no secret and sign with a throw-away certificate only", () => {
    for (const id of ["test", "frontend", "build"]) {
      expect(JSON.stringify(job(id)), id).not.toMatch(/secrets\.|vars\.|id-token/);
      expect(job(id).environment, id).toBeUndefined();
    }
  });

  it("nothing downloaded runs in a job that may sign", () => {
    const downloads = /install\.ps1|windows-smoke\.ps1/;
    expect(runsOf(job("release"))).not.toMatch(downloads);
    const start = job("start");
    expect(start.needs).toBe("release");
    expect(runsOf(start)).toMatch(downloads);
    expect(JSON.stringify(start)).not.toMatch(/secrets\.|vars\.|id-token|esigner/i);
    expect(start.environment).toBeUndefined();
  });

  it("the eSigner credentials reach only the step that loads the certificate, in the environment release", () => {
    expect(job("release").environment).toBe("release");
    const withSecrets = Object.values(flow.jobs)
      .flatMap((j) => j.steps)
      .filter((s) => JSON.stringify(s).includes("secrets."));
    expect(withSecrets.map((s) => s.run)).toEqual(["./build/windows-esigner.ps1 load"]);
    // Variables are printed unmasked in the public logs.
    expect([...new Set(JSON.stringify(flow).match(/vars\.\w+/g) ?? [])]).toEqual([
      "vars.WINDOWS_SIGN",
    ]);
    expect(runsOf(job("release"))).toContain("npm ci --ignore-scripts");
    expect(JSON.stringify(job("release"))).not.toContain("rust-cache");
  });

  it("every signature is checked, and a self-signed root is trusted on a CI runner only", () => {
    expect(read("build/release-windows.sh")).toMatch(/signed "\$f" \|\|/);
    const ps = read("build/windows-sign.ps1");
    expect(ps).toContain("verify /pa");
    expect(ps).toContain("if (-not $env:GITHUB_ACTIONS)");
    expect(read("build/windows-esigner.ps1")).toMatch(/\$sha256 = "[0-9A-F]{64}"/);
  });
});
