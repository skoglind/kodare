// @vitest-environment node
// build/apt-repo.sh run with a key made here: what apt reads, and what it trusts.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gpgHome } from "./helpers/gpg";
import { root } from "./helpers/repo";

/** Says of a package what its file name says. */
const DPKG_DEB = `#!/bin/sh
IFS=_ read -r name version arch <<END
$(basename "$2" .deb)
END
case "$3" in
  "") printf 'Package: %s\\nVersion: %s\\nArchitecture: %s\\n' "$name" "$version" "$arch" ;;
  Package) echo "$name" ;; Version) echo "$version" ;; Architecture) echo "$arch" ;;
esac
`;
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

describe.skipIf(process.platform !== "linux")("build/apt-repo.sh", () => {
  let home: ReturnType<typeof gpgHome>;
  const site = (path: string) => readFileSync(join(home.dir, "site", path), "utf8");

  beforeAll(() => {
    home = gpgHome();
    for (const dir of ["bin", "debs"]) mkdirSync(join(home.dir, dir));
    writeFileSync(join(home.dir, "bin/dpkg-deb"), DPKG_DEB, { mode: 0o755 });
    for (const deb of ["26.4.999_amd64", "26.4.1101_amd64", "26.4.1101_arm64"])
      writeFileSync(join(home.dir, "debs", `kodare_${deb}.deb`), deb);
    const env = {
      ...home.env,
      PATH: `${join(home.dir, "bin")}:${home.env.PATH}`,
      RPM_SIGN_KEY: home.makeKey("release@example.com"),
    };
    const args = ["--keep", "1", join(home.dir, "debs"), join(home.dir, "site")];
    const run = spawnSync(join(root, "build/apt-repo.sh"), args, { env, encoding: "utf8" });
    expect(run.status, run.stdout + run.stderr).toBe(0);
  });
  afterAll(() => home.remove());

  it("each package is held by the release key: through the index and the signed list of indexes", () => {
    const ring = join(home.dir, "public.kbx");
    home.gpg("--output", ring, "--export", "release@example.com");
    const good = (...files: string[]) =>
      spawnSync("gpgv", ["--keyring", ring, ...files.map((f) => join(home.dir, "site", f))]).status;
    expect(good("dists/stable/InRelease")).toBe(0);
    expect(good("dists/stable/Release.gpg", "dists/stable/Release")).toBe(0);
    for (const arch of ["amd64", "arm64"]) {
      const index = site(`dists/stable/main/binary-${arch}/Packages`);
      for (const signed of ["InRelease", "Release"])
        expect(site(`dists/stable/${signed}`)).toContain(sha256(index));
      expect(index).toContain(`\nSHA256: ${sha256(`26.4.1101_${arch}`)}\n`);
    }
  });
});
