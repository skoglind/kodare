// Whitespace hygiene by the project's `.editorconfig` (T-INV-77, DOC-07, DEC-000015 `formatting`, D-285, D-286):
// Kodare changes text the user did not type only where `.editorconfig` asks for it — on save, and on demand with the
// Format button — never by default. The rules: `trim_trailing_whitespace` (spaces and tabs before each line break and
// at the end), `end_of_line` (every line break), `insert_final_newline` (true: the text ends with a line break; false:
// it ends without one). Indentation (`indent_style`, `indent_size`, `tab_width`) only sets how Tab and Enter indent
// (indentation.ts); existing indentation is never rewritten. `charset` is a check only (`charsetNote`).
//
// A Markdown hard break (two trailing spaces) goes with trim_trailing_whitespace like any other trailing space: the
// file decides, and projects that keep hard breaks say `trim_trailing_whitespace = false` under `[*.md]` (README).
import type { EditorConfig } from "../ipc/types";

type LineBreak = "\r\n" | "\n" | "\r";

const BREAKS: Record<NonNullable<EditorConfig["endOfLine"]>, LineBreak> = {
  lf: "\n",
  crlf: "\r\n",
  cr: "\r",
};

/** The whitespace rules of `config` that change text, or null when it asks for none. */
export interface WhitespaceRules {
  trim: boolean;
  /** true: end with a line break; false: end without one; absent: as it is. */
  finalNewline?: boolean;
  /** Every line break becomes this; absent: kept. */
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

/** What `rules` would change, in words for the Format button's tooltip ("trims trailing whitespace, …"). */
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
/** Trailing spaces and tabs (and form feeds / vertical tabs); other characters, such as a no-break space, stay. */
const TRAILING = /[ \t\f\v]+$/;

/** The break most lines of `parts` end with (the first seen on a tie), "\n" without any. */
function dominant(parts: string[]): LineBreak {
  const count = new Map<string, number>();
  let best: LineBreak | null = null;
  for (let i = 1; i < parts.length; i += 2) {
    const b = parts[i] as LineBreak;
    const n = (count.get(b) ?? 0) + 1;
    count.set(b, n);
    if (best === null || n > count.get(best)!) best = b;
  }
  return best ?? "\n";
}

/**
 * `text` with `config`'s whitespace rules applied (see the top of the file); `text` itself when nothing applies. An
 * empty text stays empty.
 */
export function applyEditorConfig(text: string, config: EditorConfig | null | undefined): string {
  const rules = whitespaceRules(config);
  if (rules === null || text === "") return text;
  // Lines at even indexes, the break after each at the odd ones.
  const parts = text.split(BREAK);
  const lineBreak = rules.lineBreak ?? dominant(parts);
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

/**
 * A note when the file does not have the `charset` its `.editorconfig` names (a check only: Kodare saves UTF-8 and
 * neither adds nor removes a byte-order mark), else null.
 */
export function charsetNote(config: EditorConfig | null | undefined, text: string): string | null {
  const charset = config?.charset;
  if (charset === undefined) return null;
  const bom = text.startsWith("\uFEFF");
  if (charset === "utf-8")
    return bom
      ? ".editorconfig asks for UTF-8 without a byte-order mark; this file has one."
      : null;
  if (charset === "utf-8-bom")
    return bom
      ? null
      : ".editorconfig asks for UTF-8 with a byte-order mark; this file has none, and Kodare does not add one.";
  return `.editorconfig asks for ${charset}; Kodare saves UTF-8 only.`;
}
