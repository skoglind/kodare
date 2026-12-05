// @vitest-environment node
// T-PUB-10 (D-192, TASK-000040) — the AppImages' update information: build/release.sh has the bundler's AppImage plugin
// embed `gh-releases-zsync|skoglind|kodare|latest|kodare-<arch>.AppImage.zsync`, checks it afterwards and writes that
// .zsync beside the stable AppImage (build/appimage-tools.sh, with the pinned plugin's own zsyncmake); the release
// workflow lists the .zsync files in SHA256SUMS, which never lists itself.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const releaseSh = read("build/release.sh");
const tools = read("build/appimage-tools.sh");
const has = (tool: string) => spawnSync("sh", ["-c", `command -v ${tool}`]).status === 0;

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "kodare-appimage-update-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Step = { run?: string; name?: string; "working-directory"?: string };
const jobs = (
  parse(read(".github/workflows/release.yml")) as { jobs: Record<string, { steps: Step[] }> }
).jobs;
const sumsStep = jobs.publish?.steps.find((s) => s.run?.includes("xargs sha256sum > SHA256SUMS"));

// Linux release tooling (bash, ELF files, symbolic links): not run on Windows (TASK-000132).
const linuxTools = describe.skipIf(process.platform === "win32");

linuxTools("build/release.sh embeds the update information and writes the .zsync", () => {
  it("passes gh-releases-zsync for the stable AppImage's .zsync to the AppImage plugin", () => {
    expect(releaseSh).toContain(
      'update_info="gh-releases-zsync|skoglind|kodare|latest|kodare-$arch.AppImage.zsync"',
    );
    expect(releaseSh).toContain("LDAI_UPDATE_INFORMATION=$update_info");
    expect(releaseSh).toContain("export LDAI_RUNTIME_FILE LDAI_UPDATE_INFORMATION");
    // Before the bundler runs.
    expect(releaseSh.indexOf("export LDAI_RUNTIME_FILE LDAI_UPDATE_INFORMATION")).toBeLessThan(
      releaseSh.indexOf("npm run tauri build"),
    );
  });

  it("checks what the AppImage carries, then writes kodare-<arch>.AppImage.zsync, before SHA256SUMS", () => {
    const check = releaseSh.indexOf(
      'embedded=$(build/appimage-tools.sh update-info "$out/kodare-$arch.AppImage")',
    );
    const zsync = releaseSh.indexOf('build/appimage-tools.sh zsync "$out/kodare-$arch.AppImage"');
    expect(check).toBeGreaterThan(releaseSh.indexOf('"kodare-$arch.AppImage"'));
    expect(zsync).toBeGreaterThan(check);
    expect(releaseSh).toContain('[ "$embedded" = "$update_info" ]');
    expect(releaseSh.lastIndexOf(">SHA256SUMS")).toBeGreaterThan(zsync);
  });

  it("the tools check ignores the update information in the runtime, and zsync uses the pinned plugin", () => {
    expect(tools).toContain("for name in .digest_md5 .upd_info; do");
    expect(tools).toContain('plugin="$dir/linuxdeploy-plugin-appimage.AppImage"');
    expect(tools).toContain('[ "$(sha "$plugin")" = "$kept" ]');
    // The URL in the .zsync is the AppImage beside it (relative), under the name the update information gives.
    expect(tools).toContain('-u "$(basename "$appimage")" -o "$(basename "$appimage").zsync"');
  });

  it.skipIf(!has("objcopy") || !has("readelf"))(
    "update-info reads an ELF file's .upd_info section",
    () => {
      const dir = tempDir();
      const elf = join(dir, "plain");
      copyFileSync("/bin/true", elf);
      const info = "gh-releases-zsync|skoglind|kodare|latest|kodare-x86_64.AppImage.zsync";
      const section = Buffer.alloc(1024);
      section.write(info);
      writeFileSync(join(dir, "upd"), section);
      const withInfo = join(dir, "with-info");
      const add = spawnSync("objcopy", [
        "--add-section",
        `.upd_info=${join(dir, "upd")}`,
        elf,
        withInfo,
      ]);
      expect(add.status, String(add.stderr)).toBe(0);
      const script = join(root, "build/appimage-tools.sh");
      const r = spawnSync(script, ["update-info", withInfo], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(`${info}\n`);
      const none = spawnSync(script, ["update-info", elf], { encoding: "utf8" });
      expect(none.status).not.toBe(0);
      expect(none.stderr).toContain("no .upd_info section");
    },
  );
});

// The workflow's step runs on a Linux runner (GNU sha256sum); a macOS runner skips it (TASK-000023).
describe.skipIf(process.platform !== "linux")(
  "the release workflow publishes the .zsync files in SHA256SUMS",
  () => {
    /** Runs the publish job's SHA256SUMS step (as GitHub runs bash) in a directory with these files. */
    const runSums = (files: string[]) => {
      const dir = tempDir();
      for (const f of files) writeFileSync(join(dir, f), `${f}\n`);
      const r = spawnSync(
        "bash",
        ["--noprofile", "--norc", "-eo", "pipefail", "-c", sumsStep?.run ?? ""],
        {
          cwd: dir,
          encoding: "utf8",
        },
      );
      let sums = "";
      try {
        sums = readFileSync(join(dir, "SHA256SUMS"), "utf8");
      } catch {
        // No SHA256SUMS written.
      }
      return { status: r.status, out: r.stdout, sums };
    };
    const assets = [
      "kodare-x86_64.AppImage",
      "kodare-x86_64.AppImage.zsync",
      "kodare-aarch64.AppImage",
      "kodare-aarch64.AppImage.zsync",
      "kodare_26.4.500_x86_64.AppImage",
      "kodare-26.4.500-sbom-npm.cdx.json",
    ];

    it("lists every file once, the .zsync files included, never SHA256SUMS or a stale signature", () => {
      expect(sumsStep?.["working-directory"]).toBe("release-assets");
      // A SHA256SUMS of each architecture's build and an old signature are in the merged artifacts.
      const r = runSums([...assets, "SHA256SUMS", "SHA256SUMS.asc"]);
      expect(r.status, r.out).toBe(0);
      const names = r.sums
        .trim()
        .split("\n")
        .map((l) => l.replace(/^[0-9a-f]{64} {2}/, ""));
      // (sort's order depends on the locale; the set and the count matter.)
      expect([...names].sort()).toEqual([...assets].sort());
    });

    it("refuses a release without both .zsync files", () => {
      const r = runSums(assets.filter((a) => a !== "kodare-aarch64.AppImage.zsync"));
      expect(r.status).not.toBe(0);
      expect(r.out).toContain("::error::No kodare-aarch64.AppImage.zsync");
    });

    it("build/release.sh's own SHA256SUMS is written the same way", () => {
      expect(releaseSh).toContain(
        "find . -maxdepth 1 -type f ! -name SHA256SUMS -printf '%P\\n' | sort | xargs -r sha256sum >SHA256SUMS",
      );
    });
  },
);
