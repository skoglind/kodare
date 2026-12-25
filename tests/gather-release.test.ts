// @vitest-environment node
// build/gather-release.sh: the files of every build of a release, in one folder.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { root } from "./helpers/repo";

const linux = (rpm: string, deb: string) => [
  `kodare-${rpm}.rpm`,
  `kodare-3.1.0-1.${rpm}.rpm`,
  `kodare-${deb}.deb`,
  `kodare-${rpm}.AppImage`,
  `kodare-${rpm}.AppImage.zsync`,
];
const BUILT = {
  "linux-x86_64": linux("x86_64", "amd64"),
  "linux-aarch64": linux("aarch64", "arm64"),
  windows: ["kodare-windows-x64-setup.exe", "kodare-windows-x64.zip"],
  "macos-x86_64": ["kodare-macos-x86_64.dmg", "kodare-macos-x86_64.zip"],
};

describe.skipIf(process.platform !== "linux")("build/gather-release.sh", () => {
  let dir: string;
  const sums = (system: string) =>
    execFileSync("bash", ["-c", "sha256sum kodare* > SHA256SUMS"], {
      cwd: join(dir, "built", system),
    });
  const put = (system: string, name: string, text = name) =>
    writeFileSync(join(dir, "built", system, name), text);
  const gather = (others: string) => {
    const r = spawnSync(
      join(root, "build/gather-release.sh"),
      [join(dir, "built"), join(dir, "out"), others],
      { encoding: "utf8" },
    );
    return { status: r.status, err: r.stderr };
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kodare-gather-"));
    for (const [system, names] of Object.entries(BUILT)) {
      mkdirSync(join(dir, "built", system), { recursive: true });
      for (const n of names) put(system, n);
      sums(system);
    }
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("puts them together, without the builds' own sums", () => {
    expect(gather("windows macos-x86_64")).toEqual({ status: 0, err: "" });
    expect(readdirSync(join(dir, "out")).sort()).toEqual(Object.values(BUILT).flat().sort());
  });

  it("takes only the systems of the release", () => {
    expect(gather("").status).toBe(0);
    expect(readdirSync(join(dir, "out")).join()).not.toMatch(/windows|macos/);
  });

  it.each([
    [
      "a changed file",
      () => put("windows", "kodare-windows-x64.zip", "changed"),
      "kodare-windows-x64.zip",
    ],
    [
      "a file that its sums do not name",
      () => put("windows", "kodare-extra.zip"),
      "does not name kodare-extra.zip",
    ],
    [
      "one name from two builds",
      () => {
        put("windows", "kodare-amd64.deb");
        sums("windows");
      },
      "kodare-amd64.deb is there already",
    ],
    [
      "a build that is not there",
      () => rmSync(join(dir, "built/windows"), { recursive: true }),
      "windows",
    ],
  ])("stops at %s", (_, spoil, said) => {
    spoil();
    const r = gather("windows macos-x86_64");
    expect(r.status).not.toBe(0);
    expect(r.err).toContain(said);
  });
});
