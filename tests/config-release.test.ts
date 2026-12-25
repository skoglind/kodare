// @vitest-environment node
// The release pipeline: secrets only in the environment release, and what is published is signed.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { read, root, runsOf, type Step, workflow } from "./helpers/repo";

describe("release pipeline hardening", () => {
  const text = read(".github/workflows/release.yml");
  const flow = workflow("release.yml");
  const { jobs } = flow;
  const job = (id: string) => {
    const j = jobs[id];
    if (!j) throw new Error(`release.yml has no job ${id}`);
    return j;
  };
  const publish = job("publish");
  const tools = read("build/appimage-tools.sh");
  const releaseSh = read("build/release.sh");
  const fingerprint = flow.env.RELEASE_SIGNER_FINGERPRINT ?? "";

  it("the jobs that read release secrets, and only those, run in the environment `release`", () => {
    // The build job's one secret is the read-only token for the reviewed AppImage tools: test-*
    // tags build AppImages too, so it is read outside the environment.
    const buildSecrets = JSON.stringify(job("build")).match(/secrets\.\w+/g) ?? [];
    expect([...new Set(buildSecrets)].sort()).toEqual([
      "secrets.BUILD_TOOLS_REPOSITORY",
      "secrets.BUILD_TOOLS_TOKEN",
    ]);
    const withSecrets = Object.entries(jobs)
      .filter(([id, j]) => id !== "build" && JSON.stringify(j).includes("secrets."))
      .map(([id]) => id)
      .sort();
    expect(withSecrets).toEqual(["aur", "publish", "repositories"]);
    for (const [id, j] of Object.entries(jobs))
      expect(j.environment, id).toBe(withSecrets.includes(id) ? "release" : undefined);
    // Never for a test-* tag, and no secret at the workflow level.
    for (const id of withSecrets)
      expect(job(id).if, id).toContain("startsWith(github.ref_name, 'v')");
    expect(JSON.stringify(flow.env)).not.toContain("secrets.");
  });

  it("nothing is built for a release tag before CI has passed for its commit", () => {
    const checked = job("checked");
    expect(checked.permissions).toEqual({ actions: "read", contents: "read" });
    const r = runsOf(checked);
    expect(r).toContain('gh run list --workflow ci.yml --commit "$GITHUB_SHA" --status success');
    // A test tag releases nothing, and may be tried while CI runs.
    const ci = checked.steps.find((s) => s.run?.includes("gh run list"));
    expect(ci?.if).toBe("startsWith(github.ref_name, 'v')");
    for (const id of ["build", "sbom", "windows", "macos"])
      expect(job(id).needs, id).toBe("checked");
  });

  it("only publish writes a release: once, after every system, as a draft that is published last", () => {
    expect(publish.needs).toEqual(["checked", "build", "install-test", "sbom", "windows", "macos"]);
    // A system struck from the line is skipped, which alone would skip publish as well.
    expect(publish.if).toMatch(/^!cancelled\(\) && !failure\(\) && /);
    const r = runsOf(publish);
    const order = [
      "is published already",
      "build/gather-release.sh built release-assets",
      "gh release create",
      "gh release upload",
      "gh release edit",
    ].map((s) => r.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(r).toMatch(/gh release create "\$GITHUB_REF_NAME" --draft --verify-tag/);
    expect(r).toContain('gh release edit "$GITHUB_REF_NAME" --draft=false');
    for (const file of readdirSync(join(root, ".github/workflows"))) {
      const all = workflow(file).jobs;
      for (const [id, j] of Object.entries(all))
        if (`${file} ${id}` !== "release.yml publish") {
          expect(JSON.stringify(j), `${file} ${id}`).not.toMatch(
            /gh release (create|upload|edit|delete)/,
          );
          expect(j.permissions?.contents, `${file} ${id}`).not.toBe("write");
        }
    }
  });

  it("a package of an earlier release is listed only after build/released-packages.sh has checked it", () => {
    for (const id of ["repositories", "aur"]) {
      expect(runsOf(job(id)), id).toContain("build/released-packages.sh ");
      expect(runsOf(job(id)), id).not.toContain("gh release download");
    }
  });

  it("every job imports the key with build/signing-key.sh, which accepts only the release key", () => {
    expect(fingerprint).toMatch(/^[0-9A-F]{40}$/);
    // aur checks signatures with the public part alone.
    expect(runsOf(job("aur"))).toContain("build/signing-key.sh import-public");
    const imports = Object.entries(jobs).flatMap(([id, j]) =>
      j.steps.filter((s) => s.env?.RPM_GPG_PRIVATE_KEY !== undefined).map((s) => ({ id, s })),
    );
    expect(imports.map((i) => i.id).sort()).toEqual(["publish", "repositories"]);
    for (const { id, s } of imports) {
      expect(s.run, id).toBe("build/signing-key.sh import");
      expect(s.env, id).toEqual({
        RPM_GPG_PRIVATE_KEY: "${{ secrets.RPM_GPG_PRIVATE_KEY }}",
        RPM_GPG_PASSPHRASE: "${{ secrets.RPM_GPG_PASSPHRASE }}",
      });
    }
    expect(text).not.toContain("--import");
  });

  it("publish signs SHA256SUMS once it is complete, checks the signature, then forgets the passphrase", () => {
    const at = (pred: (s: Step) => boolean) => publish.steps.findIndex(pred);
    const rpms = at((s) => s.run?.includes("build/rpm-repo.sh sign") ?? false);
    const sums = at((s) => s.run?.includes("xargs sha256sum > SHA256SUMS") ?? false);
    const sign = at((s) => s.run === "build/signing-key.sh sign-sums release-assets/SHA256SUMS");
    const forget = at((s) => s.run === 'rm -f "$RUNNER_TEMP/rpm-passphrase"');
    const attest = at((s) => s.uses?.startsWith("actions/attest-build-provenance@") ?? false);
    const upload = at((s) => s.run?.includes("gh release upload") ?? false);
    expect(rpms).toBeGreaterThan(0);
    expect(sums).toBeGreaterThan(rpms);
    expect(sign).toBeGreaterThan(sums);
    expect(forget).toBeGreaterThan(sign);
    expect(publish.steps[forget]?.if).toBe("always()");
    expect(attest).toBeGreaterThan(sign);
    expect(upload).toBeGreaterThan(attest);
    expect(publish.steps[upload]?.run).toContain("release-assets/*");
  });

  it("only publish may write contents, attest and ask for an identity", () => {
    expect(flow.permissions).toEqual({ contents: "read" });
    for (const [id, j] of Object.entries(jobs))
      if (id !== "publish")
        expect(JSON.stringify(j.permissions ?? {}), id).not.toMatch(/write|id-token|attestations/);
  });

  it("the build job downloads nothing unpinned: exact Node.js, no cache, no install scripts", () => {
    expect(flow.env.NODE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    for (const id of ["build", "sbom"]) {
      const node = job(id).steps.find((s) => s.uses?.startsWith("actions/setup-node@"));
      expect(node?.with, id).toEqual({ "node-version": "${{ env.NODE_VERSION }}" });
    }
    expect(runsOf(job("build"))).toMatch(/^npm ci --ignore-scripts$/m);
    expect(text).not.toMatch(/cache: npm|rust-cache|actions\/cache@/);
    expect(releaseSh).toContain("LDAI_RUNTIME_FILE=$(build/appimage-tools.sh fetch)");
    expect(releaseSh).toContain('build/appimage-tools.sh check "$out/kodare-$arch.AppImage"');
  });

  it("every AppImage tool is pinned by an https URL (or our build-tools release) and SHA-256, for both architectures", () => {
    const table = (/^pins='\n([^']*)'$/m.exec(tools)?.[1] ?? "").trim().split("\n");
    const pins = table.map((line) => {
      const [file = "", arch = "", url = "", want = ""] = line.split("|");
      return { file, arch, url, want };
    });
    expect(pins.length).toBe(8);
    for (const p of pins) {
      // `mirror:<asset id>`: the reviewed copy in a private repository's build-tools release.
      expect(p.url, p.file).toMatch(
        /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[\w.-]+\/[\w.-]+|mirror:\d+)$/,
      );
      expect(p.want, p.file).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(tools).toContain("curl --proto '=https' --tlsv1.2 -fsSL");
  });
});
