// @vitest-environment node
// Contrast of both palettes (T-THEME-b, TH-03, REQ-LAY-09): every foreground/background pair Kodare draws, listed
// below, meets WCAG 2.x — ≥ 4.5:1 for text (1.4.3), ≥ 3:1 for borders, icons and status marks (1.4.11). theme.css is
// read as text (jsdom computes no styles): the dark palette is the :root block, the light palette is that block with
// the :root[data-theme="light"] block over it. Layered backgrounds (tints, selections, color-mix) are composited
// here the way the browser does (sRGB, premultiplied alpha), so the ratio is that of the colour actually painted.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "../src/styles/theme.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** The custom properties declared in the block of `selector` (theme.css has no nested blocks). */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`theme.css has no ${selector} block`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]),
  );
}

const DARK = block(":root");
const LIGHT_OVERRIDES = block(':root[data-theme="light"]');
const PALETTES: Record<string, Record<string, string>> = {
  dark: DARK,
  light: { ...DARK, ...LIGHT_OVERRIDES },
};

/** r, g, b in 0–255 and alpha in 0–1. */
type Rgba = [number, number, number, number];

/** Splits `s` at its top-level commas. */
function args(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") depth--;
    else if (s[i] === "," && depth === 0) {
      out.push(s.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(s.slice(from).trim());
  return out;
}

/** The colour of a CSS colour expression, with `var(--…)` resolved in `palette`. */
function colour(expr: string, palette: Record<string, string>, depth = 0): Rgba {
  if (depth > 10) throw new Error(`var() cycle at ${expr}`);
  const e = expr.trim();
  const v = /^var\((--[\w-]+)\)$/.exec(e);
  if (v) {
    const value = palette[v[1]!];
    if (value === undefined) throw new Error(`${v[1]} is not defined in theme.css`);
    return colour(value, palette, depth + 1);
  }
  const named: Record<string, Rgba> = {
    white: [255, 255, 255, 1],
    black: [0, 0, 0, 1],
    transparent: [0, 0, 0, 0],
  };
  if (e.toLowerCase() in named) return named[e.toLowerCase()]!;
  const hex = /^#([0-9a-f]{3,8})$/i.exec(e);
  if (hex) {
    let h = hex[1]!;
    if (h.length <= 4) h = [...h].map((c) => c + c).join("");
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
  }
  const fn = /^rgba?\((.*)\)$/i.exec(e);
  if (fn) {
    const parts = fn[1]!
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map((p) => (p.endsWith("%") ? parseFloat(p) / 100 : parseFloat(p)));
    return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
  }
  const mix = /^color-mix\(in srgb,(.*)\)$/i.exec(e);
  if (mix) {
    const [a, b] = args(mix[1]!).map((part) => {
      const m = /^(.*?)\s+([\d.]+)%$/.exec(part);
      return {
        c: colour(m ? m[1]! : part, palette, depth + 1),
        p: m ? parseFloat(m[2]!) / 100 : undefined,
      };
    });
    const pa = a!.p ?? 1 - (b!.p ?? 0.5);
    const pb = b!.p ?? 1 - pa;
    const alpha = a!.c[3] * pa + b!.c[3] * pb;
    const channel = (i: number) =>
      alpha === 0 ? 0 : (a!.c[i]! * a!.c[3] * pa + b!.c[i]! * b!.c[3] * pb) / alpha;
    return [channel(0), channel(1), channel(2), alpha];
  }
  throw new Error(`cannot read the colour "${e}"`);
}

/** `top` painted over the opaque `under`. */
const over = (top: Rgba, under: Rgba): Rgba => [
  top[0] * top[3] + under[0] * (1 - top[3]),
  top[1] * top[3] + under[1] * (1 - top[3]),
  top[2] * top[3] + under[2] * (1 - top[3]),
  1,
];

function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** A token name ("--muted") or any CSS colour expression. */
const expr = (s: string) => (s.startsWith("--") ? `var(${s})` : s);

/** The WCAG contrast ratio of `fg` on `bg` (bottom layer first; the bottom layer must be opaque). */
function ratio(fg: string, bg: string[], palette: Record<string, string>): number {
  const [base, ...layers] = bg.map((b) => colour(expr(b), palette));
  if (base![3] !== 1) throw new Error(`the bottom layer ${bg[0]} is not opaque`);
  const back = layers.reduce((under, top) => over(top, under), base!);
  const front = over(colour(expr(fg), palette), back);
  const [hi, lo] = [luminance(front), luminance(back)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const TEXT = 4.5;
/** The terminal's ANSI colours, `--ansi-<name>` (src/terminal/terminalTheme.ts). */
const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"].flatMap(
  (c) => [c, `bright-${c}`],
);
const NON_TEXT = 3;
const SURFACES = ["--bg", "--panel", "--panel-2"];
const tint = (tone: string, pct: number, base: string) =>
  `color-mix(in srgb, var(${tone}) ${pct}%, var(${base}))`;

/** `known`: a gap that predates the pair's listing, per palette — the ratio it has today (it may not get worse) and
 * why it is not fixed here. */
type Known = Record<string, { floor: number; why: string }>;
type Pair = { fg: string; bg: string[]; min: number; what: string; known?: Known };
const pair = (
  fg: string,
  bg: string | string[],
  min: number,
  what: string,
  known?: Known,
): Pair => ({ fg, bg: Array.isArray(bg) ? bg : [bg], min, what, known });

/** Every pair checked in both palettes. Add a pair here when a new token or a new combination is drawn. */
const PAIRS: Pair[] = [
  // Text on the three surfaces.
  ...[
    "--text",
    "--muted",
    "--accent",
    "--accent-2",
    "--success",
    "--danger",
    "--warning",
    "--link",
    "--decision-muted",
  ].flatMap((fg) => SURFACES.map((bg) => pair(fg, bg, TEXT, "text"))),
  // Rows: hover, the active tree row, selected lists, accent-tinted cards and their links.
  ...["--text", "--muted"].flatMap((fg) => [
    pair(fg, ["--panel", "--hover"], TEXT, "hovered row"),
    pair(fg, ["--panel", "--active-row"], TEXT, "active tree row"),
    pair(fg, ["--panel-2", "--active-row"], TEXT, "active tree row"),
    // Grey text on selected rows uses --muted-on-selection (DEC-000019).
    pair(
      fg === "--muted" ? "--muted-on-selection" : fg,
      tint("--accent", 22, "--panel"),
      TEXT,
      "selected row",
    ),
  ]),
  pair("--accent-2", tint("--accent", 8, "--panel"), TEXT, "link on an accent tint"),
  pair("--accent-2", tint("--accent", 16, "--panel"), TEXT, "link on an accent tint"),
  pair(
    "--accent-2",
    ["--panel", "color-mix(in srgb, var(--accent) 14%, transparent)"],
    TEXT,
    "badge",
  ),
  // Notices, banners, dialogs and decision cards tinted by their tone.
  pair("--text", tint("--accent", 18, "--panel"), TEXT, "sync notice"),
  pair("--text", tint("--sync-warning", 22, "--panel"), TEXT, "sync warning"),
  pair("--text", tint("--muted", 30, "--panel"), TEXT, "closed pill, neutral button hover"),
  ...["--muted", "--accent", "--success", "--warning", "--danger"].flatMap((tone) => [
    pair(
      `color-mix(in srgb, var(${tone}) 70%, var(--text))`,
      tint(tone, 10, "--panel"),
      TEXT,
      "banner",
    ),
    pair("--text", tint(tone, 12, "--panel"), TEXT, "dialog card"),
    pair("--text", tint(tone, 12, "--panel-2"), TEXT, "decision card"),
  ]),
  // Text on filled accent/status backgrounds, also while a filled button is hovered.
  ...["--accent", "--success", "--danger", "--warning"].flatMap((fill) => [
    pair("--on-fill", fill, TEXT, "pill / filled button"),
    pair(
      "--on-fill",
      `color-mix(in srgb, var(${fill}) 85%, var(--hover-mix))`,
      TEXT,
      "hovered button",
    ),
  ]),
  // Code: the editor (and its active line), the JSON/YAML tree, the Markdown preview's fences.
  ...[
    "--syn-keyword",
    "--syn-string",
    "--syn-number",
    "--syn-comment",
    "--syn-function",
    "--syn-type",
    "--syn-property",
    "--syn-meta",
  ].flatMap((fg) => [
    pair(fg, "--panel", TEXT, "code"),
    pair(fg, ["--panel", "--hover"], TEXT, "code, active line"),
    pair(fg, "--md-pre-bg", TEXT, "code fence"),
  ]),
  pair(
    "--text",
    ["--panel", "color-mix(in srgb, var(--accent) 35%, transparent)"],
    TEXT,
    "selected code",
  ),
  pair(
    "--text",
    ["--panel", "color-mix(in srgb, var(--warning) 30%, transparent)"],
    TEXT,
    "find match",
  ),
  pair("--diff-add-fg", ["--panel", "--diff-add-bg"], TEXT, "diff, added line"),
  pair("--diff-del-fg", ["--panel", "--diff-del-bg"], TEXT, "diff, deleted line"),
  // The Markdown preview, the WYSIWYG editor and decision documents.
  ...["--md-text", "--md-muted", "--link", "--md-error"].map((fg) =>
    pair(fg, "--panel", TEXT, "Markdown"),
  ),
  pair("--md-text", "--md-code-bg", TEXT, "inline code"),
  pair("--md-text", "--md-pre-bg", TEXT, "code fence"),
  // Terminals.
  pair("--text", "--panel-2", TEXT, "terminal"),
  pair("--text", ["--panel-2", "--terminal-selection"], TEXT, "terminal selection"),
  pair("--text", "--terminal-match", TEXT, "terminal find match"),
  pair("--text", "--terminal-match-active", TEXT, "terminal find, current match"),
  // The 16 ANSI colours on the terminal's background (T-THEME-d, TH-04, UX-08).
  ...ANSI.map((name) => pair(`--ansi-${name}`, "--panel-2", TEXT, "terminal ANSI colour")),
  // Non-text: control outlines, the focus ring, status marks, tab icons.
  // The focus ring (T-INV-46, D-270) is also drawn inside tabs and rows: on the active row and an accent-tinted
  // selection too.
  pair("--focus-ring", ["--panel", "--active-row"], NON_TEXT, "focus ring on the active row"),
  pair("--focus-ring", ["--panel-2", "--active-row"], NON_TEXT, "focus ring on the active row"),
  pair("--focus-ring", tint("--accent", 22, "--panel"), NON_TEXT, "focus ring on a selected row"),
  ...[
    "--control-border",
    "--focus-ring",
    "--accent",
    "--success",
    "--danger",
    "--warning",
    "--icon-jira",
    "--icon-decision",
    "--icon-pull-request",
  ].flatMap((fg) => SURFACES.map((bg) => pair(fg, bg, NON_TEXT, "non-text"))),
];

const rows = Object.entries(PALETTES).flatMap(([name, palette]) =>
  PAIRS.map((p) => {
    const r = ratio(p.fg, p.bg, palette);
    const known = p.known?.[name];
    const label = `${p.fg} on ${p.bg.join(" + ")} (${p.what}${known ? `; known gap: ${known.why}` : ""})`;
    return { name, label, ratio: r, min: known?.floor ?? p.min };
  }),
);

describe("WCAG contrast of both palettes (T-THEME-b, TH-03)", () => {
  it.each(rows.map((r) => [r.name, r.label, r.ratio.toFixed(2), r.min, r.ratio] as const))(
    "%s: %s is %s:1 (≥ %s)",
    (_palette, _label, _shown, min, r) => {
      expect(r).toBeGreaterThanOrEqual(min);
    },
  );

  it("a known gap is still a gap (remove its entry once fixed)", () => {
    for (const p of PAIRS) {
      for (const [name, known] of Object.entries(p.known ?? {})) {
        expect(ratio(p.fg, p.bg, PALETTES[name]!), `${name}: ${p.fg}`).toBeLessThan(p.min);
        expect(known.floor).toBeLessThan(p.min);
      }
    }
  });

  it("the light palette redefines only tokens the dark one has", () => {
    expect(Object.keys(LIGHT_OVERRIDES).filter((t) => !(t in DARK))).toEqual([]);
  });

  it("each palette defines a token at most once", () => {
    for (const selector of [":root", ':root[data-theme="light"]']) {
      const start = css.indexOf(`${selector} {`);
      const body = css.slice(start, css.indexOf("}", start));
      const names = [...body.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!);
      expect(
        names.filter((n, i) => names.indexOf(n) !== i),
        selector,
      ).toEqual([]);
    }
  });

  it("each palette sets the matching color-scheme (native controls and scrollbars)", () => {
    const scheme = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      return /color-scheme:\s*(\w+)/.exec(css.slice(start, css.indexOf("}", start)))?.[1];
    };
    expect(scheme(":root")).toBe("dark");
    expect(scheme(':root[data-theme="light"]')).toBe("light");
  });

  it("composites and measures like WCAG", () => {
    const p = { "--a": "#000", "--b": "rgb(255 255 255 / 0.5)" };
    expect(ratio("#fff", ["#000"], p)).toBeCloseTo(21, 5);
    expect(ratio("#777", ["#fff"], p)).toBeCloseTo(4.48, 2);
    // White at 50 % over black is #808080 (≈ 3.95:1 against white text: 1.05 / 0.266).
    expect(ratio("#fff", ["--a", "--b"], p)).toBeCloseTo(ratio("#fff", ["#808080"], p), 1);
    // color-mix with transparent keeps the hue and scales alpha.
    expect(colour("color-mix(in srgb, #ff0000 25%, transparent)", p)).toEqual([255, 0, 0, 0.25]);
  });
});
