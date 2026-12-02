// @vitest-environment node
// Guard for T-THEME-a (TH-01, AC-M0-05): every colour under src/ is a token defined in src/styles/theme.css. A literal
// colour (hex, rgb()/hsl()/…, or a named colour in a declaration) anywhere else in src/**/*.{css,ts,tsx} fails here;
// add a token to theme.css and use `var(--…)` (TypeScript that needs a concrete value reads the computed token).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colorsIn } from "../src/ui/documents/tree/css";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

/** Files allowed to hold literal colours, each with its reason. */
const ALLOWED: Record<string, string> = {
  "src/styles/theme.css": "the single definition of every colour",
  "src/ui/documents/tree/css.ts":
    "the CSS tree's vocabulary of named colours (data for swatches, not a colour used)",
};

const HEX = /(?<![\w&#])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const FUNCTION = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/g;
/** `property: value` as in CSS or a CSS-in-JS string; a named colour in the value is a literal. */
const DECLARATION = /(?<![\w-])[a-zA-Z-]+\s*:\s*([^;{}\n]*)/g;
const NOT_A_LITERAL = new Set(["transparent", "currentcolor"]);

function sources(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((n) => {
    const p = `${dir}/${n}`;
    if (statSync(join(root, p)).isDirectory()) return sources(p);
    return /\.(css|ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
  });
}

/** Each literal colour in `text` as "line: literal". */
function literalColours(text: string, css: boolean): string[] {
  const blank = (c: string) => c.replace(/[^\n]/g, " ");
  const withoutBlocks = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  // Hex and colour functions: CSS comments are skipped, TypeScript is read whole (a glob like "src/**/*.ts" in a
  // string would look like a comment). Named colours (plain words): comments are skipped in both, as prose names
  // colours ("a red line").
  const body = css ? withoutBlocks : text;
  const words = css ? withoutBlocks : withoutBlocks.replace(/(^|\s)\/\/.*$/gm, (c) => blank(c));
  const lineOf = (i: number) => text.slice(0, i).split("\n").length;
  const found = [...body.matchAll(HEX), ...body.matchAll(FUNCTION)].map(
    (m) => `${lineOf(m.index)}: ${m[0]}`,
  );
  for (const m of words.matchAll(DECLARATION)) {
    for (const c of colorsIn(m[1]!)) {
      if (/^[a-zA-Z]+$/.test(c) && !NOT_A_LITERAL.has(c.toLowerCase()))
        found.push(`${lineOf(m.index)}: ${c}`);
    }
  }
  return found;
}

describe("no literal colour outside theme.css (T-THEME-a, TH-01)", () => {
  it("every colour in src/**/*.{css,ts,tsx} is a theme token", () => {
    const offenders = sources("src")
      .filter((file) => !(file in ALLOWED))
      .flatMap((file) =>
        literalColours(read(file), file.endsWith(".css")).map((hit) => `${file}:${hit}`),
      );
    expect(offenders).toEqual([]);
  });

  it("finds the literal kinds it guards against", () => {
    const css = ".a { color: #fff; background: rgb(0 0 0 / 0.5); border-color: tomato; }";
    expect(literalColours(css, true)).toEqual(["1: #fff", "1: rgb(", "1: tomato"]);
    expect(
      literalColours("/* #fff */ .a { white-space: nowrap; color: var(--red); }", true),
    ).toEqual([]);
    expect(literalColours('const t = { color: "#c792ea" };', false)).toEqual(["1: #c792ea"]);
  });

  it("the allow-list names files that exist", () => {
    for (const file of Object.keys(ALLOWED)) expect(() => read(file)).not.toThrow();
  });
});

describe("the shadow-root styles follow the theme (T-THEME-d, TH-04)", () => {
  // The Markdown preview and decision text live in shadow roots, which the app's stylesheets do not reach; custom
  // properties inherit into them, so a switch of <html data-theme> recolours them live — as long as every colour is a
  // token that theme.css defines (a fallback, `var(--x, …)`, is fine undefined).
  it("every var() without a fallback in the preview's and decisions' CSS is a theme token", () => {
    const theme = read("src/styles/theme.css");
    const defined = new Set([...theme.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
    for (const file of [
      "src/ui/documents/markdown/previewStyle.ts",
      "src/ui/documents/decision/DecisionMarkdown.tsx",
    ]) {
      const used = [...read(file).matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]!);
      expect(used.length, file).toBeGreaterThan(0);
      expect(
        used.filter((t) => !defined.has(t)),
        file,
      ).toEqual([]);
    }
  });
});

describe("the native window background is the one exception (T-THEME-a)", () => {
  // The loading canvas is painted before any CSS exists (tauri.conf.json; page.rs and appearance.rs repeat it, and
  // page.rs's own test ties LOADING_CANVAS to tauri.conf.json; src-tauri/tests/appearance.rs ties
  // `Theme::canvas` to both palettes' --bg, T-THEME-c), so it repeats --bg instead of reading it.
  it("tauri.conf.json's backgroundColor equals --bg in theme.css", () => {
    const bg = /(?<![\w-])--bg:\s*([^;]+);/.exec(read("src/styles/theme.css"))![1]!.trim();
    const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
    expect(conf.app.windows[0].backgroundColor.toLowerCase()).toBe(bg.toLowerCase());
  });
});
