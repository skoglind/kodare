// Text the user did not type changes only where `.editorconfig` asks for it. Existing indentation
// is never rewritten. A Markdown hard break (two trailing spaces) is trimmed like any other: the
// file decides.
import type { EditorConfig } from "../ipc/types";

export type LineBreak = "\r\n" | "\n" | "\r";

const BREAKS: Record<NonNullable<EditorConfig["endOfLine"]>, LineBreak> = {
  lf: "\n",
  crlf: "\r\n",
  cr: "\r",
};

export interface WhitespaceRules {
  trim: boolean;
  /** True: end with a line break; false: end without one; absent: as it is. */
  finalNewline?: boolean;
  /** Absent: kept. */
  lineBreak?: LineBreak;
}

export function whitespaceRules(config: EditorConfig | null | undefined): WhitespaceRules | null {
  if (!config) return null;
  const rules: WhitespaceRules = { trim: config.trimTrailingWhitespace === true };
  if (config.insertFinalNewline !== undefined) rules.finalNewline = config.insertFinalNewline;
  if (config.endOfLine !== undefined) rules.lineBreak = BREAKS[config.endOfLine];
  return rules.trim || rules.finalNewline !== undefined || rules.lineBreak !== undefined
    ? rules
    : null;
}

export function describeRules(rules: WhitespaceRules): string {
  const parts: string[] = [];
  if (rules.trim) parts.push("trims trailing whitespace");
  if (rules.lineBreak !== undefined)
    parts.push(
      `uses ${rules.lineBreak === "\n" ? "LF" : rules.lineBreak === "\r\n" ? "CRLF" : "CR"} line breaks`,
    );
  if (rules.finalNewline === true) parts.push("ends the file with a line break");
  if (rules.finalNewline === false) parts.push("ends the file without a line break");
  return parts.join(", ");
}

const BREAK = /(\r\n|\r|\n)/;
/** Other characters, such as a no-break space, stay. */
const TRAILING = /[ \t\f\v]+$/;

/** The most common one: the first seen on a tie, "\n" without any. */
export function dominantBreak(breaks: readonly LineBreak[]): LineBreak {
  const count = new Map<LineBreak, number>();
  let best = breaks[0] ?? "\n";
  for (const b of breaks) {
    const n = (count.get(b) ?? 0) + 1;
    count.set(b, n);
    if (n > count.get(best)!) best = b;
  }
  return best;
}

/** An empty text stays empty. */
export function applyEditorConfig(text: string, config: EditorConfig | null | undefined): string {
  const rules = whitespaceRules(config);
  if (rules === null || text === "") return text;
  // Lines at even indexes, the break after each at the odd ones.
  const parts = text.split(BREAK);
  const lineBreak =
    rules.lineBreak ?? dominantBreak(parts.filter((_, i) => i % 2 === 1) as LineBreak[]);
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      if (rules.lineBreak !== undefined) parts[i] = rules.lineBreak;
    } else if (rules.trim) parts[i] = parts[i]!.replace(TRAILING, "");
  }
  if (rules.finalNewline === true && parts[parts.length - 1] !== "") parts.push(lineBreak, "");
  if (rules.finalNewline === false)
    while (parts.length >= 3 && parts[parts.length - 1] === "") parts.splice(-2, 2);
  return parts.join("");
}

/** A check only: Kodare saves UTF-8 and neither adds nor removes a byte-order mark. */
export function charsetNote(config: EditorConfig | null | undefined, text: string): string | null {
  const charset = config?.charset;
  if (charset === undefined) return null;
  const bom = text.startsWith("\uFEFF");
  if (charset === "utf-8")
    return bom ? ".editorconfig asks for no byte-order mark; this file has one" : null;
  if (charset === "utf-8-bom")
    return bom ? null : ".editorconfig asks for a byte-order mark; Kodare does not add one";
  return `.editorconfig asks for ${charset}; Kodare saves UTF-8`;
}
