// @vitest-environment node
// T-INV-83 (PLAT-10, DEC-000016) — the AUR package kodare-bin: build/aur-pkgbuild.sh writes its PKGBUILD and
// .SRCINFO from a release's SHA256SUMS, and the release workflow's aur job runs it and pushes to the AUR only when
// AUR_SSH_KEY is set. makepkg and namcap run in build/install-test.sh's target arch-aur (an Arch Linux container);
// here the generator is checked with bash alone.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const script = join(root, "build", "aur-pkgbuild.sh");

const amd64 = "b8afdff91ff6a113c18365f81e5e5256aeaca429f902316644ccaf35f3e327e4";
const arm64 = "2ee5fd933f45c28ad41805bb1771fee9412b6f35f9cfb732389fd27faf616006";
// A release's SHA256SUMS: the versioned and stable names of every package (build/release.sh, publish job).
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

/** Runs the generator on a SHA256SUMS text in a fresh directory; returns its output files. */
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

/** The PKGBUILD's values as makepkg sees them: sourced by bash, every array expanded. */
const sourced = (pkgbuild: string) => {
  const r = spawnSync(
    "bash",
    [
      "-c",
      'set -eu; source "$1"; for n in pkgname pkgver pkgrel pkgdesc url arch license depends optdepends provides ' +
        "conflicts options source_x86_64 source_aarch64 sha256sums_x86_64 sha256sums_aarch64; do " +
        'declare -n a=$n; for v in "${a[@]}"; do printf "%s=%s\\n" "$n" "$v"; done; unset -n a; done; ' +
        "declare -F package >/dev/null && echo package=defined",
      "bash",
      pkgbuild,
    ],
    { encoding: "utf8" },
  );
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim().split("\n");
};

// The script runs on the release workflow's Linux runner (GNU tools); a macOS runner skips it (TASK-000023).
describe.skipIf(process.platform !== "linux")("build/aur-pkgbuild.sh", () => {
  it("writes the version and both architectures' sources and SHA-256 from SHA256SUMS", () => {
    const r = generate(sample("26.4.380"), "26.4.380");
    expect(r.status, r.err).toBe(0);
    const url = "https://github.com/skoglind/kodare/releases/download/v26.4.380";
    expect(r.pkgbuild).toMatch(/^pkgname=kodare-bin$/m);
    expect(r.pkgbuild).toMatch(/^pkgver=26\.4\.380$/m);
    expect(r.pkgbuild).toMatch(/^pkgrel=1$/m);
    expect(r.pkgbuild).toContain(`sha256sums_x86_64=('${amd64}')`);
    expect(r.pkgbuild).toContain(`sha256sums_aarch64=('${arm64}')`);
    expect(r.srcinfo).toContain(
      `\tsource_x86_64 = kodare-bin-26.4.380-amd64.deb::${url}/kodare_26.4.380_amd64.deb\n` +
        `\tsha256sums_x86_64 = ${amd64}\n` +
        `\tsource_aarch64 = kodare-bin-26.4.380-arm64.deb::${url}/kodare_26.4.380_arm64.deb\n` +
        `\tsha256sums_aarch64 = ${arm64}\n`,
    );
    expect(r.srcinfo.startsWith("pkgbase = kodare-bin\n")).toBe(true);
    expect(r.srcinfo.endsWith("\npkgname = kodare-bin\n")).toBe(true);
  });

  it("writes a PKGBUILD bash parses, and a .SRCINFO with the same values", () => {
    const r = generate(sample("26.4.380"), "26.4.380");
    expect(spawnSync("bash", ["-n", join(r.out, "PKGBUILD")]).status).toBe(0);
    const values = sourced(join(r.out, "PKGBUILD"));
    expect(values).toContain("package=defined");
    // Every pkgbase value of .SRCINFO is in the sourced PKGBUILD (in .SRCINFO's spelling), and the reverse.
    const info = r.srcinfo
      .split("\n")
      .filter((l) => l.startsWith("\t"))
      .map((l) => l.slice(1).replace(" = ", "="));
    expect(info.sort()).toEqual(values.filter((v) => !/^(pkgname|package)=/.test(v)).sort());
    expect(values).toEqual(
      expect.arrayContaining([
        "arch=x86_64",
        "arch=aarch64",
        "provides=kodare",
        "conflicts=kodare",
        "options=!strip",
        "options=!debug",
      ]),
    );
  });

  it("depends on the Arch Linux names of the .deb's Depends and of every library the binaries link", () => {
    const values = sourced(join(generate(sample("26.4.380"), "26.4.380").out, "PKGBUILD"));
    const depends = values.filter((v) => v.startsWith("depends=")).map((v) => v.slice(8));
    // The .deb: curl, libdbus-1-3, libwebkit2gtk-4.1-0, libgtk-3-0, libc6; the app also links cairo, gdk-pixbuf,
    // GLib, libsoup 3 and libgcc_s; the icons need hicolor-icon-theme (namcap).
    expect(depends).toEqual([
      "cairo",
      "curl",
      "dbus",
      "gdk-pixbuf2",
      "glib2",
      "glibc",
      "gtk3",
      "hicolor-icon-theme",
      "libgcc",
      "libsoup3",
      "webkit2gtk-4.1",
    ]);
    const deb = JSON.parse(read("src-tauri/tauri.conf.json")).bundle.linux.deb.depends as string[];
    expect(deb).toEqual(["curl", "libdbus-1-3", "libc6 (>= 2.34)"]);
    const optional = values.filter((v) => v.startsWith("optdepends=")).map((v) => v.split(":")[0]);
    expect(optional).toEqual(["optdepends=git", "optdepends=github-cli"]);
  });

  it("package() unpacks the .deb's data and keeps the licences under the package's name", () => {
    const { pkgbuild } = generate(sample("26.4.380"), "26.4.380");
    expect(pkgbuild).toContain('bsdtar -xpf "$srcdir"/data.tar.* -C "$pkgdir"');
    expect(pkgbuild).toContain('"$pkgdir/usr/share/licenses/$pkgname/"');
  });

  it("--pkgrel changes the release of the package only", () => {
    const r = generate(sample("26.4.380"), "--pkgrel", "2", "26.4.380");
    expect(r.status, r.err).toBe(0);
    expect(r.pkgbuild).toMatch(/^pkgrel=2$/m);
    expect(r.srcinfo).toContain("\tpkgrel = 2\n");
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

describe("the release workflow's aur job", () => {
  type Step = {
    uses?: string;
    run?: string;
    name?: string;
    if?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  };
  type Job = { if?: string; needs?: string; environment?: string; steps: Step[] };
  const jobs = (parse(read(".github/workflows/release.yml")) as { jobs: Record<string, Job> }).jobs;
  const aur = jobs.aur!;
  const runs = aur.steps.map((s) => s.run ?? "").join("\n");

  it("runs after publish, for a v* tag only, in the environment `release`", () => {
    expect(aur.needs).toBe("publish");
    expect(aur.if).toBe(jobs["apt-repo"]?.if);
    expect(aur.environment).toBe("release");
  });

  it("writes the PKGBUILD from the release's SHA256SUMS after checking the .deb files against it", () => {
    const at = (needle: string) => aur.steps.findIndex((s) => s.run?.includes(needle));
    expect(runs).toContain("sha256sum -c --ignore-missing --strict SHA256SUMS");
    expect(runs).toContain('build/aur-pkgbuild.sh "${GITHUB_REF_NAME#v}" debs/SHA256SUMS aur-out');
    expect(at("build/aur-pkgbuild.sh")).toBeGreaterThan(at("sha256sum -c"));
    const upload = aur.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
    expect(upload?.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(upload?.with).toMatchObject({
      name: "aur-kodare-bin",
      path: "aur-out/",
      "include-hidden-files": true,
    });
  });

  it("pushes to the AUR only with AUR_SSH_KEY, to the pinned host key, and forgets the key", () => {
    const push = aur.steps.find((s) => s.env?.AUR_SSH_KEY !== undefined);
    expect(push?.env).toEqual({ AUR_SSH_KEY: "${{ secrets.AUR_SSH_KEY }}" });
    expect(push?.run).toMatch(/^if \[ -z "\$AUR_SSH_KEY" \]; then\n[^\n]*\n\s+exit 0\nfi\n/);
    expect(push?.run).toContain("-o StrictHostKeyChecking=yes");
    expect(push?.run).toContain("git clone ssh://aur@aur.archlinux.org/kodare-bin.git aur-repo");
    expect(push?.run).toContain("git push origin HEAD:master");
    // Never over a newer version on the AUR.
    expect(push?.run).toContain("sort -V");
    // The pinned key is the one whose fingerprint aur.archlinux.org publishes.
    const blob = /aur\.archlinux\.org ssh-ed25519 (\S+)'/.exec(push?.run ?? "")?.[1] ?? "";
    const fingerprint = createHash("sha256")
      .update(Buffer.from(blob, "base64"))
      .digest("base64")
      .replace(/=+$/, "");
    expect(fingerprint).toBe("RFzBCUItH9LZS0cKB5UE6ceAYhBD5C8GeOBip8Z11+4");
    const forget = aur.steps.find((s) => s.run === 'rm -f "$RUNNER_TEMP/aur-key"');
    expect(forget?.if).toBe("always()");
  });

  it("the install tests build and install the same PKGBUILD in Arch Linux", () => {
    const test = read("build/install-test.sh");
    expect(test).toMatch(/^ {2}"arch-aur\|aur\|docker\.io\/library\/archlinux:latest@sha256:/m);
    expect(test).toContain("bash /aur-pkgbuild.sh");
    expect(test).toContain("makepkg --printsrcinfo) | diff -u /build/.SRCINFO -");
    expect(test).toContain("runuser -u builder -- makepkg --nodeps --noconfirm");
    expect(test).toContain('pacman -U --noconfirm "$built"');
  });
});
