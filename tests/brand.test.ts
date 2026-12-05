// @vitest-environment node
// Brand tests — AC-M0-04 (path-only logo), AC-M0-05 (kodare.se theme tokens in the dark palette; a light palette
// may redefine them once, T-THEME-b).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// Expected values copied from https://kodare.se/style.css (2026-11-24), as listed in AC-M0-05.
const KODARE_SE_TOKENS: Record<string, string> = {
  "--bg": "#0b1017",
  "--panel": "#111923",
  "--panel-2": "#0d151e",
  "--border": "#263443",
  "--text": "#e8edf3",
  "--muted": "#8795a6",
  "--accent": "#4ea1ff",
  "--accent-2": "#77b9ff",
  "--success": "#39d98a",
  "--danger": "#ff626d",
  "--warning": "#f4b740",
};

describe("theme tokens (AC-M0-05)", () => {
  const css = read("src/styles/theme.css").replace(/\/\*[\s\S]*?\*\//g, "");
  /** The body of the block of `selector` (theme.css has no nested blocks). */
  const block = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    return start < 0 ? "" : css.slice(start, css.indexOf("}", start));
  };
  const defs = (text: string, name: string) =>
    [...text.matchAll(new RegExp(`(?<![\\w-])${name}:\\s*([^;]+);`, "g"))].map((m) => m[1]!.trim());
  const dark = block(":root");
  const light = block(':root[data-theme="light"]');

  it.each(Object.entries(KODARE_SE_TOKENS))(
    "%s is %s in the dark palette (:root), defined once",
    (name, value) => {
      expect(defs(dark, name)).toEqual([value]);
    },
  );

  // A second palette may redefine a token once (T-THEME-b, TH-03); there are no other definitions.
  it.each(Object.keys(KODARE_SE_TOKENS))(
    "%s has one definition per palette and none outside the two palettes",
    (name) => {
      expect(defs(light, name).length).toBeLessThanOrEqual(1);
      expect(defs(css, name).length).toBe(defs(dark, name).length + defs(light, name).length);
    },
  );

  it('theme.css has exactly the two palettes: :root (dark) and :root[data-theme="light"]', () => {
    // Besides them only macOS's and Windows's fonts (TASK-000122, TASK-000132), which define no colour.
    expect([...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1]!.trim())).toEqual([
      ":root",
      ':root[data-platform="mac"]',
      ':root[data-platform="windows"]',
      ':root[data-theme="light"]',
    ]);
    for (const platform of ["mac", "windows"]) {
      const fonts =
        new RegExp(`:root\\[data-platform="${platform}"\\] \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
      expect(
        [...fonts.matchAll(/(--[\w-]+):/g)].map((m) => m[1]),
        platform,
      ).toEqual(["--font-ui", "--font-mono"]);
    }
  });
});

describe("theme tokens are defined only in theme.css (AC-M0-05)", () => {
  const cssFiles = (dir: string): string[] =>
    readdirSync(join(root, dir)).flatMap((n) => {
      const p = `${dir}/${n}`;
      if (statSync(join(root, p)).isDirectory()) return cssFiles(p);
      return n.endsWith(".css") && p !== "src/styles/theme.css" ? [p] : [];
    });

  it("no other stylesheet under src/ redefines a kodare.se token", () => {
    const redefinitions = cssFiles("src").flatMap((file) =>
      Object.keys(KODARE_SE_TOKENS)
        .filter((name) => new RegExp(`(?<![\\w-])${name}\\s*:`).test(read(file)))
        .map((name) => `${file}: ${name}`),
    );
    expect(redefinitions).toEqual([]);
  });
});

describe("path-only logo (AC-M0-04)", () => {
  it("the bundled icon.svg is identical to the brand source assets/brand/kodare-paths.svg", () => {
    expect(read("src-tauri/icons/icon.svg")).toBe(read("assets/brand/kodare-paths.svg"));
  });

  it.each(["assets/brand/kodare-paths.svg", "src-tauri/icons/icon.svg"])(
    "%s has no <text> and keeps the logo colours",
    (file) => {
      const svg = read(file);
      expect(svg).not.toMatch(/<text[\s>]/);
      expect(svg).toMatch(/<path\b/);
      // Colours of the original kodare.se logo.
      expect(svg).toContain("#1E293B");
      expect(svg).toContain("#38BDF8");
    },
  );
});

// PNG width/height live in the IHDR chunk at bytes 16-23 (big-endian).
function pngSize(file: string): [number, number] {
  const buf = readFileSync(join(root, file));
  expect(buf.subarray(1, 4).toString("ascii")).toBe("PNG");
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

describe("icon set (AC-M0-04)", () => {
  // Sizes required by AC-M0-04 (64 px added for the hicolor 64x64 theme slot).
  const REQUIRED: Record<string, number> = {
    "src-tauri/icons/32x32.png": 32,
    "src-tauri/icons/64x64.png": 64,
    "src-tauri/icons/128x128.png": 128,
    "src-tauri/icons/128x128@2x.png": 256,
    "src-tauri/icons/icon.png": 512,
  };

  it.each(Object.entries(REQUIRED))("%s is %ipx square", (file, px) => {
    expect(pngSize(file)).toEqual([px, px]);
  });

  it("bundle config references every required PNG and nothing missing", () => {
    const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
    const listed: string[] = conf.bundle.icon.map((p: string) => `src-tauri/${p}`);
    expect(new Set(listed)).toEqual(new Set(Object.keys(REQUIRED)));
  });
});
