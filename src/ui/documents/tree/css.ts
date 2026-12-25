// Tolerant like a browser: what cannot be read is skipped, an unclosed block ends at the end of the
// file.
import type { Tree, TreeNode } from "./model";

/** 1-based. */
export function lineIndex(text: string): (pos: number) => number {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

export function parseCss(text: string): Tree {
  const lineAt = lineIndex(text);
  let pos = 0;

  /** Returns whether there was a comment or a string at `pos`. */
  const skipOpaque = (): boolean => {
    const c = text[pos];
    if (c === "/" && text[pos + 1] === "*") {
      const end = text.indexOf("*/", pos + 2);
      pos = end < 0 ? text.length : end + 2;
      return true;
    }
    if (c === '"' || c === "'") {
      pos++;
      while (pos < text.length && text[pos] !== c && text[pos] !== "\n")
        pos += text[pos] === "\\" ? 2 : 1;
      pos++;
      return true;
    }
    return false;
  };

  /** Up to `{`, `;` or `}` outside parentheses, brackets, strings and comments. */
  const prelude = (): { start: number; end: number; stop: string | undefined } => {
    while (
      pos < text.length &&
      (/\s/.test(text[pos]!) || (text[pos] === "/" && text[pos + 1] === "*"))
    )
      if (!skipOpaque()) pos++;
    const start = pos;
    let nest = 0;
    while (pos < text.length) {
      if (skipOpaque()) continue;
      const c = text[pos]!;
      // An unquoted url(…) is one token: no comments or strings inside it.
      if (c === "(" && /url$/i.test(text.slice(Math.max(0, pos - 3), pos))) {
        let q = pos + 1;
        while (q < text.length && /\s/.test(text[q]!)) q++;
        if (text[q] !== '"' && text[q] !== "'") {
          const close = text.indexOf(")", q);
          pos = close < 0 ? text.length : close + 1;
          continue;
        }
      }
      if (c === "(" || c === "[") nest++;
      else if ((c === ")" || c === "]") && nest > 0) nest--;
      else if (nest === 0 && (c === "{" || c === ";" || c === "}")) break;
      pos++;
    }
    return { start, end: pos, stop: text[pos] };
  };

  const clean = (s: string) =>
    s
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\s+/g, " ")
      .trim();

  const block = (depth: number): TreeNode[] => {
    const out: TreeNode[] = [];
    for (;;) {
      const { start, end, stop } = prelude();
      const head = clean(text.slice(start, end));
      if (stop === undefined) {
        // A last declaration without ';' still counts.
        if (head) out.push(...statement(head, start, end));
        return out;
      }
      if (stop === "}") {
        if (head) out.push(...statement(head, start, end));
        pos++;
        if (depth > 0) return out;
        continue; // a stray '}' at the top level is skipped
      }
      if (stop === ";") {
        pos++;
        if (head) out.push(...statement(head, start, pos));
        continue;
      }
      pos++;
      const children = depth < 64 ? block(depth + 1) : skipBlock();
      if (!head) continue;
      out.push({
        key: head,
        type: head.startsWith("@") ? "atrule" : "rule",
        children,
        line: lineAt(start),
        range: [start, pos],
      });
    }
  };

  const skipBlock = (): TreeNode[] => {
    let nest = 1;
    while (pos < text.length && nest > 0) {
      if (skipOpaque()) continue;
      if (text[pos] === "{") nest++;
      else if (text[pos] === "}") nest--;
      pos++;
    }
    return [];
  };

  const statement = (head: string, start: number, end: number): TreeNode[] => {
    const line = lineAt(start);
    if (head.startsWith("@")) return [{ key: head, type: "atrule", line, range: [start, end] }];
    const colon = head.indexOf(":");
    if (colon <= 0) return [];
    const property = head.slice(0, colon).trim();
    let value = head.slice(colon + 1).trim();
    const important = /!\s*important$/i.test(value);
    if (important) value = value.replace(/\s*!\s*important$/i, "");
    const colors = colorsIn(value);
    return [
      {
        key: property,
        type: "decl",
        value,
        line,
        range: [start, end],
        ...(important ? { important } : {}),
        ...(colors.length > 0 ? { colors } : {}),
      },
    ];
  };

  return { kind: "css", root: { key: "", type: "rule", children: block(0) } };
}

export const isCustomProperty = (name: string): boolean => name.startsWith("--");

const NAMED =
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood " +
  "cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod " +
  "darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon " +
  "darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray " +
  "dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green " +
  "greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon " +
  "lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon " +
  "lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen " +
  "magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue " +
  "mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy " +
  "oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred " +
  "papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon " +
  "sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan " +
  "teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen transparent";
const NAMED_SET = new Set(NAMED.split(" "));

const COLOR =
  /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|\b[a-zA-Z]+\b/g;

/** At most 4: hex, colour functions and named colours. */
export function colorsIn(value: string): string[] {
  const plain = value.replace(/url\([^)]*\)|"[^"]*"|'[^']*'/gi, " ");
  const out: string[] = [];
  for (const m of plain.matchAll(COLOR)) {
    const s = m[0];
    if (/^[a-zA-Z]+$/.test(s) && !NAMED_SET.has(s.toLowerCase())) continue;
    // A word that is part of a longer name (`var(--red)`, `red-500`) is not a colour.
    const before = plain[m.index - 1];
    const after = plain[m.index + s.length];
    if (
      /^[a-zA-Z]/.test(s) &&
      ((before && /[-\w]/.test(before)) || (after && /[-\w(]/.test(after)))
    )
      continue;
    out.push(s);
    if (out.length === 4) break;
  }
  return out;
}
