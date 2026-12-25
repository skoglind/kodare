// The file is kept line for line: a change replaces only the value's characters in its own line.

export { isSettingsFile } from "../../state/documents";

export type SettingKind = "bool" | "number" | "path" | "text";

export interface SettingEntry {
  /** 0-based. */
  line: number;
  /** Null before any section. */
  section: string | null;
  key: string;
  /** Quotes and escapes removed. */
  value: string;
  kind: SettingKind;
  /** The comment lines right above it (no blank line between). */
  description: string;
  /** By its name: masked until shown. */
  secret: boolean;
  /** In the line, end exclusive, quotes included. */
  start: number;
  end: number;
  quote: '"' | "'" | null;
}

interface SettingsDoc {
  lines: string[];
  eol: "\n" | "\r\n";
  entries: SettingEntry[];
}

const COMMENT = /^\s*[#;!]/;
const SECTION = /^\s*\[([^\]]+)\]\s*(?:[#;].*)?$/;
// `export KEY=value` (.env), `key = value`, `key: value` (.properties, .ini).
const ENTRY = /^(\s*)(export\s+)?([^\s=:#;[\]][^=:]*?)\s*([=:])\s*(.*)$/;

const BOOLS: Record<string, string> = {
  true: "false",
  false: "true",
  yes: "no",
  no: "yes",
  on: "off",
  off: "on",
};

export function kindOf(value: string): SettingKind {
  if (Object.hasOwn(BOOLS, value.toLowerCase())) return "bool";
  if (/^-?\d+(\.\d+)?$/.test(value)) return "number";
  if (/^(~|\.{0,2})\/\S*$/.test(value)) return "path";
  return "text";
}

export function isSecret(key: string): boolean {
  return (
    /(^|[_.-])(key|token|secret|password|passwd|pwd|credentials?)$/i.test(key) ||
    /password|token|secret/i.test(key)
  );
}

/** Quoted (with its quote), or up to an inline ` #` comment. */
function valueSpan(
  rest: string,
  restStart: number,
): { start: number; end: number; quote: '"' | "'" | null } {
  const q = rest[0];
  if (q === '"' || q === "'") {
    for (let i = 1; i < rest.length; i++) {
      if (q === '"' && rest[i] === "\\") {
        i++;
        continue;
      }
      if (rest[i] === q) return { start: restStart, end: restStart + i + 1, quote: q };
    }
  }
  const hash = rest.search(/\s+#/);
  const raw = hash >= 0 ? rest.slice(0, hash) : rest;
  const trimmed = raw.replace(/\s+$/, "");
  return { start: restStart, end: restStart + trimmed.length, quote: null };
}

function unquote(text: string, quote: '"' | "'" | null): string {
  if (quote === null) return text;
  const inner = text.slice(1, -1);
  return quote === '"' ? inner.replace(/\\(["\\])/g, "$1") : inner;
}

export function parseSettings(text: string): SettingsDoc {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const entries: SettingEntry[] = [];
  let section: string | null = null;
  let comments: string[] = [];
  lines.forEach((line, i) => {
    if (line.trim() === "") {
      comments = [];
      return;
    }
    if (COMMENT.test(line)) {
      comments.push(line.replace(/^\s*[#;!]+\s?/, ""));
      return;
    }
    const sec = SECTION.exec(line);
    if (sec) {
      section = sec[1]!.trim();
      comments = [];
      return;
    }
    const m = ENTRY.exec(line);
    // `key: value` only for a one-word key: `proxy_pass http://x;` (nginx) is not a setting named
    // `proxy_pass http`.
    if (!m || (m[4] === ":" && /\s/.test(m[3]!.trim()))) {
      comments = [];
      return;
    }
    const key = m[3]!.trim();
    const restStart = line.length - m[5]!.length;
    const span = valueSpan(m[5]!, restStart);
    const value = unquote(line.slice(span.start, span.end), span.quote);
    entries.push({
      line: i,
      section,
      key,
      value,
      kind: kindOf(value),
      description: comments.join("\n"),
      secret: isSecret(key),
      ...span,
    });
    comments = [];
  });
  return { lines, eol, entries };
}

/** In its own quote, or quoted when it would not survive bare. */
function encode(entry: SettingEntry, value: string): string {
  const quote = entry.quote ?? (/^\s|\s$|\s#|^["']/.test(value) ? '"' : null);
  if (quote === null) return value;
  if (quote === "'") return `'${value}'`;
  return `"${value.replace(/(["\\])/g, "\\$1")}"`;
}

export function setValue(doc: SettingsDoc, entry: SettingEntry, value: string): string {
  const lines = doc.lines.slice();
  const line = lines[entry.line]!;
  lines[entry.line] = line.slice(0, entry.start) + encode(entry, value) + line.slice(entry.end);
  return lines.join(doc.eol);
}

/** In the same family and case (`Yes` → `No`, `ON` → `OFF`). */
export function toggled(value: string): string {
  const lower = value.toLowerCase();
  if (!Object.hasOwn(BOOLS, lower)) return value; // not `in`: `constructor` is on every object's prototype
  const other = BOOLS[lower]!;
  if (value === value.toUpperCase()) return other.toUpperCase();
  if (value[0] === value[0]!.toUpperCase()) return other[0]!.toUpperCase() + other.slice(1);
  return other;
}

export const isOn = (value: string): boolean => ["true", "yes", "on"].includes(value.toLowerCase());
