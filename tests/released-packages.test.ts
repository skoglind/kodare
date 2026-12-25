// @vitest-environment node
// build/released-packages.sh and the check it shares with the release: a key made here, and a `gh` that serves a folder.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gpgHome } from "./helpers/gpg";
import { root } from "./helpers/repo";

const GH = `#!/usr/bin/env bash
set -euo pipefail
if [ "$2" = list ]; then ls "$RELEASES" | sort -rV; exit 0; fi
tag=$3; shift 3; dir=; patterns=()
while [ $# -gt 0 ]; do
  case "$1" in --dir) dir=$2 ;; --pattern) patterns+=("$2") ;; esac
  shift 2
done
n=0
for p in "\${patterns[@]}"; do for f in "$RELEASES/$tag"/$p; do
  if [ -f "$f" ]; then cp "$f" "$dir/"; n=1; fi
done; done
[ "$n" = 1 ] || { echo "no assets match the file pattern" >&2; exit 1; }
`;

describe.skipIf(process.platform !== "linux")("build/released-packages.sh", () => {
  let home: ReturnType<typeof gpgHome>;
  let dir: string;
  const releases = () => join(dir, "releases");
  /** Of the version, with the .deb's text; signed by `key`, or not at all. */
  const release = (v: string, text: string, key?: string) => {
    const to = join(releases(), `v${v}`);
    mkdirSync(to, { recursive: true });
    writeFileSync(join(to, `kodare_${v}_amd64.deb`), text);
    execFileSync("bash", ["-c", "sha256sum *.deb > SHA256SUMS"], { cwd: to });
    if (key) home.gpg("--yes", "-u", key, "--armor", "--detach-sign", join(to, "SHA256SUMS"));
  };
  const run = (...args: string[]) => {
    const out = join(dir, "out");
    rmSync(out, { recursive: true, force: true });
    const r = spawnSync(join(root, "build/released-packages.sh"), args, {
      env: home.env,
      encoding: "utf8",
    });
    return {
      status: r.status,
      err: r.stderr,
      files: existsSync(out) ? readdirSync(out).sort() : [],
    };
  };
  const newest = (n: string) =>
    run("--newest", n, "v3.1.0", join(dir, "out"), "kodare_*_amd64.deb");

  beforeAll(() => {
    home = gpgHome();
    dir = home.dir;
    for (const d of ["bin", "releases"]) mkdirSync(join(dir, d));
    writeFileSync(join(dir, "bin/gh"), GH);
    chmodSync(join(dir, "bin/gh"), 0o755);
    const key = home.makeKey("release@example.com");
    Object.assign(home.env, {
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      RELEASES: releases(),
      RELEASE_SIGNER_FINGERPRINT: key,
    });
    release("1.4.373", "unsigned");
    release("2.4.881", "older", key);
    release("2.4.1090", "old", key);
    release("3.1.0", "new", key);
  });
  afterAll(() => home.remove());

  it("takes the newest releases that are signed, and passes over one that never was", () => {
    expect(newest("5")).toMatchObject({
      status: 0,
      files: [
        "SHA256SUMS.v2.4.1090",
        "SHA256SUMS.v2.4.881",
        "SHA256SUMS.v3.1.0",
        "kodare_2.4.1090_amd64.deb",
        "kodare_2.4.881_amd64.deb",
        "kodare_3.1.0_amd64.deb",
      ],
    });
    expect(newest("2").files).toEqual([
      "SHA256SUMS.v2.4.1090",
      "SHA256SUMS.v3.1.0",
      "kodare_2.4.1090_amd64.deb",
      "kodare_3.1.0_amd64.deb",
    ]);
  });

  it("the release asked for must be signed itself", () => {
    const r = run("v1.4.373", join(dir, "out"), "kodare_*_amd64.deb");
    expect(r.status).not.toBe(0);
    expect(r.err).toContain("v1.4.373 has no SHA256SUMS.asc");
  });

  it("stops at a package that was changed after the release", () => {
    const deb = join(releases(), "v2.4.881/kodare_2.4.881_amd64.deb");
    const before = readFileSync(deb);
    writeFileSync(deb, "changed");
    const r = newest("5");
    writeFileSync(deb, before);
    expect(r.status).not.toBe(0);
    expect(r.err).toContain(
      "kodare_2.4.881_amd64.deb is not the file that SHA256SUMS of v2.4.881 names",
    );
    expect(r.files).not.toContain("kodare_2.4.881_amd64.deb");
  });

  it("stops at a package that the sums do not name", () => {
    const extra = join(releases(), "v3.1.0/kodare_9.9.9_amd64.deb");
    writeFileSync(extra, "extra");
    const r = newest("1");
    rmSync(extra);
    expect(r.status).not.toBe(0);
    expect(r.err).toContain(
      "kodare_9.9.9_amd64.deb is not the file that SHA256SUMS of v3.1.0 names",
    );
  });

  it("stops at sums signed by another key, and at sums changed after they were signed", () => {
    release("3.2.0", "theirs", home.makeKey("other@example.com"));
    const other = run("v3.2.0", join(dir, "out"), "*.deb");
    release("3.2.0", "changed with its sums");
    const changed = run("v3.2.0", join(dir, "out"), "*.deb");
    rmSync(join(releases(), "v3.2.0"), { recursive: true });
    for (const r of [other, changed]) {
      expect(r.status).not.toBe(0);
      expect(r.err).toContain("SHA256SUMS.asc");
      expect(r.files).toEqual([]);
    }
  });
});
