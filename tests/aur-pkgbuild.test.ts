// @vitest-environment node
// The AUR package kodare-bin: the generator with bash alone. makepkg and namcap run in
// build/install-test.sh's target arch-aur.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { root, workflow } from "./helpers/repo";

const script = join(root, "build", "aur-pkgbuild.sh");

const amd64 = "b8afdff91ff6a113c18365f81e5e5256aeaca429f902316644ccaf35f3e327e4";
const arm64 = "2ee5fd933f45c28ad41805bb1771fee9412b6f35f9cfb732389fd27faf616006";
// The versioned and stable names of every package.
const sample = (v: string) =>
  [
    `${amd64}  kodare-amd64.deb`,
    `${arm64}  kodare-arm64.deb`,
    `${"1".repeat(64)}  kodare-${v}-1.x86_64.rpm`,
    `${"2".repeat(64)}  kodare-${v}-sbom-npm.cdx.json`,
    `${amd64}  kodare_${v}_amd64.deb`,
    // sha256sum's binary form (*name) and upper-case hex are read too.
    `${arm64.toUpperCase()} *kodare_${v}_arm64.deb`,
    `${"3".repeat(64)}  kodare_${v}_x86_64.AppImage`,
  ].join("\n") + "\n";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** In a fresh directory; returns its output files. */
const generate = (sums: string, ...args: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "kodare-aur-"));
  dirs.push(dir);
  writeFileSync(join(dir, "SHA256SUMS"), sums);
  const out = join(dir, "out");
  const r = spawnSync(script, [...args, join(dir, "SHA256SUMS"), out], { encoding: "utf8" });
  const file = (name: string) =>
    existsSync(join(out, name)) ? readFileSync(join(out, name), "utf8") : "";
  return {
    status: r.status,
    err: r.stderr,
    out,
    pkgbuild: file("PKGBUILD"),
    srcinfo: file(".SRCINFO"),
  };
};

// The script needs GNU tools.
describe.skipIf(process.platform !== "linux")("build/aur-pkgbuild.sh", () => {
  it("takes each architecture's SHA-256 from SHA256SUMS", () => {
    const r = generate(sample("26.4.380"), "26.4.380");
    expect(r.status, r.err).toBe(0);
    expect(r.pkgbuild).toContain(`sha256sums_x86_64=('${amd64}')`);
    expect(r.pkgbuild).toContain(`sha256sums_aarch64=('${arm64}')`);
  });

  it("refuses what it cannot use, and writes nothing then", () => {
    const missing = sample("26.4.380")
      .split("\n")
      .filter((l) => !l.includes("_arm64.deb"))
      .join("\n");
    const cases: [string, string[], RegExp][] = [
      [sample("26.4.380"), ["v26.4.380"], /not a release version/],
      [sample("26.4.380"), ["26.4"], /not a release version/],
      [sample("26.4.380"), ["--pkgrel", "0", "26.4.380"], /--pkgrel/],
      // Another version's files are not this one's.
      [sample("26.4.379"), ["26.4.380"], /no SHA-256 for kodare_26\.4\.380_amd64\.deb/],
      [missing, ["26.4.380"], /no SHA-256 for kodare_26\.4\.380_arm64\.deb/],
      [
        sample("26.4.380") + `${"f".repeat(64)}  kodare_26.4.380_amd64.deb\n`,
        ["26.4.380"],
        /different SHA-256/,
      ],
      [`${amd64.slice(1)}  kodare_26.4.380_amd64.deb\n`, ["26.4.380"], /no SHA-256/],
    ];
    for (const [sums, args, message] of cases) {
      const r = generate(sums, ...args);
      expect(r.status, args.join(" ")).not.toBe(0);
      expect(r.err, args.join(" ")).toMatch(message);
      expect(r.pkgbuild + r.srcinfo).toBe("");
    }
    expect(spawnSync(script, ["26.4.380"]).status).toBe(2);
  });
});

it("the release pushes to the AUR with AUR_SSH_KEY in one step only, to the pinned host key", () => {
  const aur = workflow("release.yml").jobs.aur!;
  const push = aur.steps.find((s) => s.env?.AUR_SSH_KEY !== undefined);
  expect(push?.env).toEqual({ AUR_SSH_KEY: "${{ secrets.AUR_SSH_KEY }}" });
  expect(push?.run).toContain("-o StrictHostKeyChecking=yes");
  // Never over a newer version on the AUR.
  expect(push?.run).toContain("sort -V");
  // Its fingerprint is the one aur.archlinux.org publishes.
  const blob = /aur\.archlinux\.org ssh-ed25519 (\S+)'/.exec(push?.run ?? "")?.[1] ?? "";
  const fingerprint = createHash("sha256")
    .update(Buffer.from(blob, "base64"))
    .digest("base64")
    .replace(/=+$/, "");
  expect(fingerprint).toBe("RFzBCUItH9LZS0cKB5UE6ceAYhBD5C8GeOBip8Z11+4");
  const forget = aur.steps.find((s) => s.run === 'rm -f "$RUNNER_TEMP/aur-key"');
  expect(forget?.if).toBe("always()");
});
