// The AppStream MetaInfo of the RPM, the .deb, the AppImage, the Flatpak and the snap (T-PUB-07g, PLAT-07): fills in
// the template src-tauri/desktop/app.kodare.Kodare.metainfo.xml for one version.
//
//   node build/metainfo.ts [--version <v>] [--date <YYYY-MM-DD>] [--desktop-id <file>.desktop] <out file>
//
// --desktop-id names the package's desktop entry as the launchable instead of the template's
// (app.kodare.Kodare.desktop, which the RPM and the .deb install): the Flatpak's build runs this with its own entry
// (flatpak/app.kodare.Kodare.yml, so `flatpak info` shows the version that was built; TASK-000127), the snap's with
// kodare.desktop (snap/snapcraft.yaml, TASK-000130).
//
// <v> is the package version (26.4.373; default: build/version.sh). The screenshot is docs/images/overview.png at the
// release's tag (https://raw.githubusercontent.com/skoglind/kodare/v<v>/docs/images/overview.png): the tag is made
// from the commit this runs on, so the picture is there when the file is. The releases are written from CHANGELOG.md,
// newest first: this version (its own section `## <display version> … (…, <date>)`, as the release runbook renames
// "Unreleased" before a release; without one — a test-* tag, a local build — the "Unreleased" section, dated --date,
// default the commit's date in UTC), then every earlier version section with its date. A section's Markdown becomes
// AppStream's description markup: paragraphs, its `###` headings as emphasised paragraphs, its bullets as one list
// each, `code` as <code>, **bold** as <em>, links as their text.
//
// build/release.sh writes the file into every package (/usr/share/metainfo/app.kodare.Kodare.metainfo.xml);
// build/metainfo-check.sh validates it with appstreamcli, locally and in CI (tests/metainfo.test.ts covers the rest).
// Runs with Node.js 22.18 or newer as it is (type stripping), with no dependencies.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const METAINFO_ID = "app.kodare.Kodare";
export const TEMPLATE = "src-tauri/desktop/app.kodare.Kodare.metainfo.xml";
export const SCREENSHOT = "docs/images/overview.png";
const RELEASES_URL = "https://github.com/skoglind/kodare/releases/tag/v";

export interface ChangelogSection {
  /** The package version (26.4.373) of a version section; null for "Unreleased". */
  version: string | null;
  /** The release date in the heading (YYYY-MM-DD); null when it has none. */
  date: string | null;
  /** The Markdown below the heading. */
  body: string;
}

export interface Release {
  version: string;
  date: string;
  body: string;
}

const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The `## ` sections of CHANGELOG.md: "Unreleased" and the version headings (`## 26.4.0373 … (beta, 2026-11-28)`). */
export function parseChangelog(markdown: string): ChangelogSection[] {
  const sections: ChangelogSection[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    const body = current.lines.join("\n").trim();
    if (/^unreleased\b/i.test(current.heading)) sections.push({ version: null, date: null, body });
    else {
      const v = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})\b/.exec(current.heading);
      if (v) {
        const date = /\b(\d{4}-\d{2}-\d{2})\b/.exec(current.heading)?.[1] ?? null;
        sections.push({ version: v.slice(1, 4).map(Number).join("."), date, body });
      }
    }
  };
  for (const line of markdown.split("\n")) {
    const h = /^## (.+)$/.exec(line);
    if (h) {
      flush();
      current = { heading: (h[1] ?? "").trim(), lines: [] };
    } else current?.lines.push(line);
  }
  flush();
  return sections;
}

/** Compares two package versions numerically (26.4.99 < 26.4.373). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** The releases for <version>, newest first (see the top). */
export function releasesFor(changelog: string, version: string, date: string): Release[] {
  if (!VERSION.test(version)) throw new Error(`'${version}' is not a package version (26.4.373)`);
  if (!DATE.test(date)) throw new Error(`'${date}' is not a date (YYYY-MM-DD)`);
  const sections = parseChangelog(changelog);
  const own = sections.find((s) => s.version === version);
  const unreleased = sections.find((s) => s.version === null);
  const releases: Release[] = [
    {
      version,
      date: own?.date ?? date,
      body: own?.body ?? unreleased?.body ?? "",
    },
  ];
  const older = sections
    .filter((s): s is ChangelogSection & { version: string; date: string } =>
      Boolean(s.version && s.date && compareVersions(s.version, version) < 0),
    )
    .sort((a, b) => compareVersions(b.version, a.version));
  for (const s of older) releases.push({ version: s.version, date: s.date, body: s.body });
  return releases;
}

const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One line of Markdown as AppStream inline markup (text, <code>, <em>). */
export function inline(text: string): string {
  // Links become their text and autolinks their address, before code spans are split off (a link text can hold one).
  const plain = text
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1")
    .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return plain
    .split(/(`[^`]+`)/)
    .map((part) =>
      /^`[^`]+`$/.test(part)
        ? `<code>${escapeXml(part.slice(1, -1))}</code>`
        : escapeXml(part).replace(/\*\*([^*]+)\*\*/g, "<em>$1</em>"),
    )
    .join("");
}

/** A CHANGELOG section's Markdown as AppStream description markup (<p>, <ul>/<li>), one element per line. */
export function descriptionMarkup(markdown: string): string[] {
  const out: string[] = [];
  let para: string[] = [];
  let items: string[] = [];
  let item: string[] | null = null;
  const endItem = () => {
    if (item?.length) items.push(`<li>${inline(item.join(" "))}</li>`);
    item = null;
  };
  const endList = () => {
    endItem();
    if (items.length) out.push("<ul>", ...items.map((i) => `  ${i}`), "</ul>");
    items = [];
  };
  const endPara = () => {
    const text = inline(para.join(" "));
    if (text) out.push(`<p>${text}</p>`);
    para = [];
  };
  for (const raw of markdown.split("\n")) {
    const line = raw.trimEnd();
    const heading = /^#{3,6} (.+)$/.exec(line);
    const bullet = /^\s*(?:[-*]|\d+\.) (.*)$/.exec(line);
    if (heading) {
      endPara();
      endList();
      const text = inline(heading[1] ?? "");
      if (text) out.push(`<p><em>${text}</em></p>`);
    } else if (bullet) {
      endPara();
      endItem();
      item = [bullet[1] ?? ""];
    } else if (line.trim() === "") {
      endPara();
      endItem();
    } else if (item && /^\s/.test(line)) item.push(line);
    else {
      endList();
      para.push(line);
    }
  }
  endPara();
  endList();
  return out;
}

/** The <release> elements, indented for the template's <releases>. */
export function releasesXml(releases: Release[], indent = "    "): string {
  const lines: string[] = [];
  for (const r of releases) {
    const description = descriptionMarkup(r.body);
    lines.push(`<release version="${r.version}" date="${r.date}">`);
    if (description.length)
      lines.push("  <description>", ...description.map((l) => `    ${l}`), "  </description>");
    lines.push(`  <url type="details">${RELEASES_URL}${r.version}</url>`, "</release>");
  }
  return lines.map((l, i) => (i === 0 ? l : `${indent}${l}`)).join("\n");
}

const LAUNCHABLE = /<launchable type="desktop-id">[^<]*<\/launchable>/g;
const DESKTOP_ID = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.desktop$/;

/** The template filled in for <version>: the screenshot's tag and the releases; `desktopId` replaces the launchable. */
export function renderMetainfo(
  template: string,
  changelog: string,
  version: string,
  date: string,
  desktopId?: string,
): string {
  for (const placeholder of ["{{tag}}", "{{releases}}"])
    if (template.split(placeholder).length !== 2)
      throw new Error(`the template must hold ${placeholder} exactly once`);
  let out = template;
  if (desktopId !== undefined) {
    if (!DESKTOP_ID.test(desktopId))
      throw new Error(
        `'${desktopId}' is not a desktop entry's file name (app.kodare.Kodare.desktop)`,
      );
    if ((template.match(LAUNCHABLE) ?? []).length !== 1)
      throw new Error("the template must hold one desktop-id launchable");
    out = out.replace(LAUNCHABLE, `<launchable type="desktop-id">${desktopId}</launchable>`);
  }
  return out
    .replace("{{tag}}", `v${version}`)
    .replace("{{releases}}", releasesXml(releasesFor(changelog, version, date)));
}

/** The commit's date in UTC (YYYY-MM-DD); today's outside a git checkout. */
function commitDate(root: string): string {
  try {
    const d = execFileSync(
      "git",
      ["-C", root, "log", "-1", "--format=%cd", "--date=format-local:%Y-%m-%d"],
      {
        encoding: "utf8",
        env: { ...process.env, TZ: "UTC0" },
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    if (DATE.test(d)) return d;
  } catch {
    // Not a git checkout: today.
  }
  return new Date().toISOString().slice(0, 10);
}

function main(argv: string[]): void {
  const root = join(import.meta.dirname, "..");
  const usage =
    "usage: node build/metainfo.ts [--version <v>] [--date <YYYY-MM-DD>] [--desktop-id <file>.desktop] <out file>";
  let version: string | undefined;
  let date: string | undefined;
  let desktopId: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === "--version") version = argv[++i];
    else if (a === "--date") date = argv[++i];
    else if (a === "--desktop-id") desktopId = argv[++i] ?? "";
    else if (a.startsWith("-")) throw new Error(usage);
    else rest.push(a);
  }
  const out = rest[0];
  if (rest.length !== 1 || !out || (argv.includes("--version") && !version)) throw new Error(usage);
  version ??= execFileSync(join(root, "build", "version.sh"), { encoding: "utf8" }).trim();
  date ??= commitDate(root);
  const xml = renderMetainfo(
    readFileSync(join(root, TEMPLATE), "utf8"),
    readFileSync(join(root, "CHANGELOG.md"), "utf8"),
    version,
    date,
    desktopId,
  );
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, xml);
}

if (import.meta.filename === process.argv[1]) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`metainfo: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
