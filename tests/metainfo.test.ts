// @vitest-environment node
// T-PUB-07g (PLAT-07, TASK-000033) — the AppStream MetaInfo of the RPM, the .deb and the AppImage: build/metainfo.ts
// fills in src-tauri/desktop/app.kodare.Kodare.metainfo.xml for a version (the screenshot at the release's tag, a
// <release> per CHANGELOG section), build/release.sh puts it into every package, and build/metainfo-check.sh validates
// it with appstreamcli locally and in CI.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  METAINFO_ID,
  SCREENSHOT,
  TEMPLATE,
  compareVersions,
  descriptionMarkup,
  inline,
  parseChangelog,
  releasesFor,
  renderMetainfo,
} from "../build/metainfo.ts";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const template = read(TEMPLATE);
const changelog = read("CHANGELOG.md");
const has = (tool: string) => spawnSync("sh", ["-c", `command -v ${tool}`]).status === 0;

const sample = [
  "# Changelog",
  "",
  "Intro.",
  "",
  "## Unreleased",
  "",
  "### Terminals",
  "",
  "- A `kodare <folder>` start; see [the manual](https://kodare.app/manual) and **Settings › General**.",
  "  It continues here & <here>.",
  "- Second.",
  "",
  "## 26.4.0400 — a release (beta, 2026-12-10)",
  "",
  "Opening paragraph <https://github.com/skoglind/kodare/issues>.",
  "",
  "- One.",
  "",
  "## 26.4.0373 — first public release (beta, 2026-11-28)",
  "",
  "- First.",
  "",
].join("\n");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("build/metainfo.ts", () => {
  it("reads CHANGELOG sections: Unreleased and versions with their dates", () => {
    const s = parseChangelog(sample);
    expect(s.map((x) => [x.version, x.date])).toEqual([
      [null, null],
      ["26.4.400", "2026-12-10"],
      ["26.4.373", "2026-11-28"],
    ]);
    // The real CHANGELOG has the first release.
    expect(parseChangelog(changelog)).toContainEqual(
      expect.objectContaining({ version: "26.4.373", date: "2026-11-28" }),
    );
    expect(compareVersions("26.4.99", "26.4.373")).toBeLessThan(0);
    expect(compareVersions("27.1.1", "26.4.999")).toBeGreaterThan(0);
  });

  it("a release's own section wins; without one, Unreleased with the given date; then the older ones", () => {
    const own = releasesFor(sample, "26.4.400", "2026-12-31");
    expect(own.map((r) => [r.version, r.date])).toEqual([
      ["26.4.400", "2026-12-10"],
      ["26.4.373", "2026-11-28"],
    ]);
    const next = releasesFor(sample, "26.4.420", "2026-12-20");
    expect(next.map((r) => [r.version, r.date])).toEqual([
      ["26.4.420", "2026-12-20"],
      ["26.4.400", "2026-12-10"],
      ["26.4.373", "2026-11-28"],
    ]);
    expect(next[0]?.body).toContain("### Terminals");
    // Newer sections than the version are not listed (an old tag rebuilt).
    expect(releasesFor(sample, "26.4.380", "2026-11-29").map((r) => r.version)).toEqual([
      "26.4.380",
      "26.4.373",
    ]);
    expect(() => releasesFor(sample, "26.4", "2026-11-29")).toThrow();
    expect(() => releasesFor(sample, "26.4.380", "29/11/2026")).toThrow();
  });

  it("turns Markdown into AppStream description markup", () => {
    expect(inline("a `x<y>` [link `c`](https://e.example) **b** & <https://u.example/x>")).toBe(
      "a <code>x&lt;y&gt;</code> link <code>c</code> <em>b</em> &amp; https://u.example/x",
    );
    const body = parseChangelog(sample)[0]?.body ?? "";
    expect(descriptionMarkup(body)).toEqual([
      "<p><em>Terminals</em></p>",
      "<ul>",
      "  <li>A <code>kodare &lt;folder&gt;</code> start; see the manual and <em>Settings › General</em>. It continues here &amp; &lt;here&gt;.</li>",
      "  <li>Second.</li>",
      "</ul>",
    ]);
    expect(descriptionMarkup("Para one\ncontinued.\n\n- Item")).toEqual([
      "<p>Para one continued.</p>",
      "<ul>",
      "  <li>Item</li>",
      "</ul>",
    ]);
  });

  it("fills in the screenshot's tag and the releases", () => {
    const xml = renderMetainfo(template, sample, "26.4.420", "2026-12-20");
    expect(xml).not.toContain("{{");
    expect(xml).toContain(
      '<image type="source" width="1600" height="1000">https://raw.githubusercontent.com/skoglind/kodare/v26.4.420/docs/images/overview.png</image>',
    );
    expect(xml).toContain('<release version="26.4.420" date="2026-12-20">');
    expect(xml).toContain(
      '<url type="details">https://github.com/skoglind/kodare/releases/tag/v26.4.420</url>',
    );
    expect(xml.indexOf('version="26.4.420"')).toBeLessThan(xml.indexOf('version="26.4.373"'));
    expect(() => renderMetainfo("<releases/>", sample, "26.4.420", "2026-12-20")).toThrow();
  });

  it("the template: Kodare's ID, the packages' desktop entry as launchable, the binaries", () => {
    expect(template).toContain(`<id>${METAINFO_ID}</id>`);
    // The RPM's and .deb's desktop file is named after the app id (build/release.sh renames the bundler's
    // <productName>.desktop, TASK-000125).
    const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
    expect(template).toContain(
      `<launchable type="desktop-id">${conf.identifier}.desktop</launchable>`,
    );
    expect(read("build/metainfo-check.sh")).toContain(
      `desktop="$tmp/usr/share/applications/${conf.identifier}.desktop"`,
    );
    for (const bin of ["kodare", "kodare-decision", "kodare-task"])
      expect(template).toContain(`<binary>${bin}</binary>`);
    // Every package writes it from the template (the Flatpak's and the snap's copy is gone, TASK-000130).
    expect(existsSync(join(root, "flatpak/app.kodare.Kodare.metainfo.xml"))).toBe(false);
  });

  it("another desktop entry as the launchable (the Flatpak's, TASK-000127)", () => {
    const xml = renderMetainfo(
      template,
      sample,
      "26.4.420",
      "2026-12-20",
      "app.kodare.Kodare.desktop",
    );
    expect(xml).toContain('<launchable type="desktop-id">app.kodare.Kodare.desktop</launchable>');
    expect(xml.match(/<launchable /g)).toHaveLength(1);
    expect(xml).toContain('<release version="26.4.420" date="2026-12-20">');
    for (const bad of ["", "x", "a b.desktop", "../x.desktop", "x.desktop<"])
      expect(() => renderMetainfo(template, sample, "26.4.420", "2026-12-20", bad)).toThrow();
    expect(() =>
      renderMetainfo("{{tag}} {{releases}}", sample, "26.4.420", "2026-12-20", "a.desktop"),
    ).toThrow(/launchable/);
  });

  it("the Flatpak's build writes it for the version it builds (TASK-000127)", () => {
    type Module = { name: string; "build-commands": string[] };
    const manifest = parse(read("flatpak/app.kodare.Kodare.yml")) as { modules: Module[] };
    const commands = manifest.modules.find((m) => m.name === "kodare")?.["build-commands"] ?? [];
    expect(commands).toContain(
      'node build/metainfo.ts --version "$(build/version.sh)" --desktop-id app.kodare.Kodare.desktop ' +
        "/app/share/metainfo/app.kodare.Kodare.metainfo.xml",
    );
    expect(commands.join("\n")).not.toContain(
      "install -Dm644 flatpak/app.kodare.Kodare.metainfo.xml",
    );
    // The desktop entry it names is the one the Flatpak installs.
    expect(commands.join("\n")).toContain(
      "install -Dm644 flatpak/app.kodare.Kodare.desktop /app/share/applications/app.kodare.Kodare.desktop",
    );
  });

  it("the snap's build writes it for the version it builds, naming the snap's desktop entry (TASK-000130)", () => {
    type Part = { "override-build": string };
    const yaml = parse(read("snap/snapcraft.yaml")) as { parts: Record<string, Part> };
    const build = yaml.parts.kodare?.["override-build"] ?? "";
    expect(build).toContain(
      'node build/metainfo.ts --version "$v" --desktop-id kodare.desktop \\\n' +
        '  "$CRAFT_PART_INSTALL/usr/share/metainfo/app.kodare.Kodare.metainfo.xml"',
    );
    // $v is the version the binaries are built with, set before.
    expect(build.indexOf("v=$(build/version.sh)")).toBeGreaterThanOrEqual(0);
    expect(build.indexOf("v=$(build/version.sh)")).toBeLessThan(build.indexOf("build/metainfo.ts"));
    expect(build).not.toContain("flatpak/app.kodare.Kodare.metainfo.xml");
    // The desktop entry it names is the one the snap installs.
    expect(build).toContain(
      'install -Dm644 kodare.desktop "$CRAFT_PART_INSTALL/usr/share/applications/kodare.desktop"',
    );
    // node comes from a build snap (CI's snapcore/action-build); snap/pack-in-container.sh installs Node 22 instead.
    expect(read("snap/snapcraft.yaml")).toMatch(/build-snaps:\n {6}- node\/22\/stable\n/);
  });

  it("the screenshot is a 1600x1000 PNG in the repository (so it is at every tag made from it)", () => {
    const png = readFileSync(join(root, SCREENSHOT));
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(png.subarray(12, 16).toString("latin1")).toBe("IHDR");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1600, 1000]);
    // The screenshot script is private (build/publish-exclude.txt): checked only where it exists.
    if (existsSync(join(root, "build/site-screenshots.sh")))
      expect(read("build/site-screenshots.sh")).toContain('"$here/docs/images/overview.png"');
  });

  it("the command line writes the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "kodare-metainfo-"));
    dirs.push(dir);
    const out = join(dir, "m.xml");
    const r = spawnSync(
      process.execPath,
      [join(root, "build/metainfo.ts"), "--version", "26.4.999", "--date", "2026-12-24", out],
      { encoding: "utf8" },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(out, "utf8")).toContain('<release version="26.4.999" date="2026-12-24">');
    expect(spawnSync(process.execPath, [join(root, "build/metainfo.ts")]).status).toBe(1);
    const flatpak = join(dir, "f.xml");
    const f = spawnSync(
      process.execPath,
      [
        join(root, "build/metainfo.ts"),
        "--version",
        "26.4.999",
        "--desktop-id",
        "app.kodare.Kodare.desktop",
        flatpak,
      ],
      { encoding: "utf8" },
    );
    expect(f.status, f.stderr).toBe(0);
    expect(readFileSync(flatpak, "utf8")).toContain(
      '<launchable type="desktop-id">app.kodare.Kodare.desktop</launchable>',
    );
    const bad = spawnSync(
      process.execPath,
      [join(root, "build/metainfo.ts"), "--desktop-id", "no", join(dir, "x.xml")],
      { encoding: "utf8" },
    );
    expect(bad.status).toBe(1);
  });

  it.skipIf(!has("appstreamcli") || !has("desktop-file-validate"))(
    "build/metainfo-check.sh validates it with appstreamcli and desktop-file-validate",
    () => {
      const r = spawnSync(join(root, "build/metainfo-check.sh"), ["--version", "26.4.999"], {
        encoding: "utf8",
      });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("newest 26.4.999; valid");
    },
  );
});

describe("the packages carry it (build/release.sh, install tests, CI)", () => {
  const releaseSh = read("build/release.sh");

  it("build/release.sh writes it for the version and adds it to the RPM, the .deb and the AppImage", () => {
    expect(releaseSh).toContain("metainfo_path=/usr/share/metainfo/app.kodare.Kodare.metainfo.xml");
    expect(releaseSh).toContain('node build/metainfo.ts --version "$version" "$metainfo"');
    expect(releaseSh).toContain('\\"$metainfo_path\\":\\"$metainfo\\"');
    // $extra goes into the RPM's and the .deb's files; the AppImage gets the same with a MetaInfo of its own whose
    // launchable is the bundler's Kodare.desktop (TASK-000129), checked in the built AppImage.
    expect(releaseSh).toMatch(
      /\\"rpm\\":\{\\"files\\":\$extra\},\\"deb\\":\{\\"files\\":\$extra\},\\"appimage\\":\{\\"files\\":\$extra_appimage\}/,
    );
    expect(releaseSh).toContain(
      'node build/metainfo.ts --version "$version" --desktop-id "$bundler_entry" "$metainfo_appimage"',
    );
    expect(releaseSh).toContain('extra_appimage=${extra/\\"$metainfo\\"/\\"$metainfo_appimage\\"}');
    expect(releaseSh).toContain('if [ "$launchable" != "$bundler_entry" ]; then');
    // And the contents check asks for it in each.
    expect(releaseSh).toContain(
      'for f in "${binaries[@]/#//usr/bin/}" "$metainfo_path" "/usr/share/applications/$entry"; do',
    );
    expect(read("build/install-test.sh")).toContain(
      'local metainfo="$root/usr/share/metainfo/app.kodare.Kodare.metainfo.xml"',
    );
  });

  it("CI validates it on every push", () => {
    type Job = { "runs-on": string; steps: { run?: string; uses?: string }[] };
    const jobs = (parse(read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> }).jobs;
    const runs = (jobs.metainfo?.steps ?? []).map((s) => s.run ?? "").join("\n");
    expect(runs).toContain("sudo apt-get install -y appstream desktop-file-utils");
    expect(runs).toMatch(/^build\/metainfo-check\.sh$/m);
    const check = read("build/metainfo-check.sh");
    expect(check).toContain('appstreamcli validate --no-net "$metainfo"');
    expect(check).toContain('desktop-file-validate "$desktop"');
    expect(check).toContain('appstreamcli validate-tree --no-net "$tmp"');
  });
});
