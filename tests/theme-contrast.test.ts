// @vitest-environment node
// The main colours meet WCAG 2.x in every palette with every accent: ≥ 4.5:1 for text (1.4.3), ≥ 3:1
// for borders, icons and status marks (1.4.11). theme.css is read as text, as jsdom
// computes no styles; layered backgrounds are composited as the browser does (sRGB, premultiplied
// alpha).
import { expect, it } from "vitest";
import { read } from "./helpers/repo";

const css = read("src/styles/theme.css").replace(/\/\*[\s\S]*?\*\//g, "");
/** theme.css has no nested blocks. */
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
/** Every palette with what it counts as, as `Palette` in src/ipc/types/settings.ts. */
const KINDS = { dark: "dark", soft: "dark", black: "dark", light: "light", warm: "light" } as const;
const ACCENTS = ["blue", "green", "violet", "orange", "pink", "grey"];
/** Dark and light are the bases, and blue is their own accent. */
const BASES = ["dark", "light", "blue"];
const overrides = (selector: string, name: string) =>
  BASES.includes(name)
    ? {}
    : block(`${selector}[data-${selector.includes("theme") ? "accent" : "palette"}="${name}"]`);
const PALETTES: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(KINDS).flatMap(([name, kind]) =>
    ACCENTS.map((accent) => [
      `${name}, ${accent}`,
      {
        ...DARK,
        ...(kind === "light" ? LIGHT_OVERRIDES : {}),
        ...overrides(":root", name),
        ...overrides(`:root[data-theme="${kind}"]`, accent),
      },
    ]),
  ),
);

/** r, g, b in 0–255 and alpha in 0–1. */
type Rgba = [number, number, number, number];

/** Splits at the top-level commas. */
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

/** Of a CSS colour expression, with `var(--…)` resolved in `palette`. */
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

/** `under` must be opaque. */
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

/** WCAG's; `bg` has the bottom layer first, which must be opaque. */
function ratio(fg: string, bg: string[], palette: Record<string, string>): number {
  const [base, ...layers] = bg.map((b) => colour(expr(b), palette));
  if (base![3] !== 1) throw new Error(`the bottom layer ${bg[0]} is not opaque`);
  const back = layers.reduce((under, top) => over(top, under), base!);
  const front = over(colour(expr(fg), palette), back);
  const [hi, lo] = [luminance(front), luminance(back)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const TEXT = 4.5;
const NON_TEXT = 3;
const SURFACES = ["--bg", "--panel", "--panel-2"];
const each = (names: string) => names.split(" ").map((n) => `--${n}`);
/** `--ansi-<name>` (src/terminal/terminalTheme.ts). */
const ANSI = each("black red green yellow blue magenta cyan white").flatMap((c) => [
  c.replace("--", "--ansi-"),
  c.replace("--", "--ansi-bright-"),
]);
const FILLS = each("accent info success danger warning review");

type Pair = [fg: string, bg: string[], min: number];
const PAIRS: Pair[] = [
  ...each(
    "text muted accent accent-2 info info-2 success danger warning review link decision-muted",
  ).flatMap((fg) => SURFACES.map((bg): Pair => [fg, [bg], TEXT])),
  ...each("control-border focus-ring icon-jira icon-decision icon-pull-request").flatMap((fg) =>
    SURFACES.map((bg): Pair => [fg, [bg], NON_TEXT]),
  ),
  // Pills and filled buttons.
  ...FILLS.map((fill): Pair => ["--on-fill", [fill], TEXT]),
  // Rows.
  ...each("text muted").flatMap((fg): Pair[] => [
    [fg, ["--panel", "--hover"], TEXT],
    [fg, ["--panel", "--active-row"], TEXT],
  ]),
  ["--muted-on-selection", ["color-mix(in srgb, var(--accent) 22%, var(--panel))"], TEXT],
  // The editor, the Markdown preview and the diff.
  ...each("keyword string number comment function type property meta").flatMap((n): Pair[] => {
    const fg = n.replace("--", "--syn-");
    return [
      [fg, ["--panel"], TEXT],
      [fg, ["--md-pre-bg"], TEXT],
    ];
  }),
  ...each("md-text md-muted md-error").map((fg): Pair => [fg, ["--panel"], TEXT]),
  ["--diff-add-fg", ["--panel", "--diff-add-bg"], TEXT],
  ["--diff-del-fg", ["--panel", "--diff-del-bg"], TEXT],
  // The terminal.
  ...ANSI.map((fg): Pair => [fg, ["--panel-2"], TEXT]),
  ["--text", ["--panel-2", "--terminal-selection"], TEXT],
];

it.each(Object.entries(PALETTES))("%s: text and marks are seen", (_name, palette) => {
  const low = PAIRS.map(([fg, bg, min]) => ({ fg, bg, min, is: ratio(fg, bg, palette) }))
    .filter(({ is, min }) => is < min)
    .map(({ fg, bg, min, is }) => `${fg} on ${bg.join(" + ")} is ${is.toFixed(2)}:1, not ${min}:1`);
  expect(low).toEqual([]);
});
