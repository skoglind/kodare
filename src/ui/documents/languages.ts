// Which syntax a document is highlighted as (REQ-DOC-08, AC-M3-23): by exact name, then extension. The editor maps
// the language key to a CodeMirror extension (CodeView.tsx); anything else is plain text.
export type LanguageKey =
  | "json"
  | "jsonc"
  | "yaml"
  | "toml"
  | "sql"
  | "javascript"
  | "typescript"
  | "jsx"
  | "tsx"
  | "rust"
  | "python"
  | "markdown"
  | "shell";

const BY_NAME: Record<string, LanguageKey> = {
  "cargo.lock": "toml",
  "poetry.lock": "toml",
  pipfile: "toml",
  "rust-toolchain": "toml",
  ".bashrc": "shell",
  ".bash_profile": "shell",
  ".bash_aliases": "shell",
  ".bash_logout": "shell",
  ".profile": "shell",
  ".zshrc": "shell",
  ".zprofile": "shell",
  ".zshenv": "shell",
  pkgbuild: "shell",
  // JSON files that commonly carry comments.
  "tsconfig.json": "jsonc",
  "jsconfig.json": "jsonc",
  ".eslintrc.json": "jsonc",
};

const BY_EXTENSION: Record<string, LanguageKey> = {
  json: "json",
  jsonc: "jsonc",
  json5: "jsonc",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sql: "sql",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  rs: "rust",
  py: "python",
  pyi: "python",
  md: "markdown",
  markdown: "markdown",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
};

/** The language of a file name (and, for names without an extension, a `#!` first line), or null for plain text. */
export function languageOf(name: string, text = ""): LanguageKey | null {
  const lower = name.toLowerCase();
  if (Object.hasOwn(BY_NAME, lower)) return BY_NAME[lower]!;
  const dot = lower.lastIndexOf(".");
  if (dot > 0) {
    const ext = lower.slice(dot + 1);
    return Object.hasOwn(BY_EXTENSION, ext) ? BY_EXTENSION[ext]! : null;
  }
  // Scripts without an extension: by their interpreter line.
  const first = text.slice(0, 200).split(/\r?\n|\r/, 1)[0] ?? "";
  if (first.startsWith("#!")) {
    if (/\b(ba|z|k|da)?sh\b/.test(first)) return "shell";
    if (/\bpython[0-9.]*\b/.test(first)) return "python";
    if (/\b(node|deno|bun)\b/.test(first)) return "javascript";
  }
  return null;
}

/**
 * The line separator written back (F-T-M3-07-15): CRLF when the first line break is CRLF, else LF. CodeMirror reads
 * \r\n, \r and \n as line breaks; on save every break is written with this separator.
 */
export function lineSeparatorOf(text: string): "\r\n" | "\n" {
  const i = text.indexOf("\n");
  return i > 0 && text[i - 1] === "\r" ? "\r\n" : "\n";
}

/**
 * The document position of 1-based `line` and an optional `[start, end)` range within it (UTF-16 units, as
 * CodeMirror counts), clamped to the document (REQ-DOC-17).
 */
export function positionOf(
  lineStarts: (line: number) => { from: number; length: number } | null,
  lines: number,
  line: number,
  range?: [number, number],
): { anchor: number; head: number } {
  const n = Math.min(Math.max(1, line), Math.max(1, lines));
  const l = lineStarts(n) ?? { from: 0, length: 0 };
  const [a, b] = range ?? [0, 0];
  const clamp = (x: number) => l.from + Math.min(Math.max(0, x), l.length);
  return { anchor: clamp(a), head: clamp(b) };
}
