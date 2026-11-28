// Structured files as trees (REQ-DOC-19, D-057): JSON (and JSONC: comments, trailing commas) with a parser of its own
// that keeps each node's line and names the line of an error (WebKit's JSON.parse gives no position); JSON Lines as
// one node per line; YAML with `yaml` (lines from its ranges); TOML with `smol-toml` (no lines). CSS is in css.ts.
import { LineCounter, isAlias, isMap, isPair, isScalar, isSeq, parseAllDocuments } from "yaml";
import { TomlDate, TomlError, parse as parseTomlText } from "smol-toml";
import type { Node as YamlNode } from "yaml";
import { lineIndex, parseCss } from "./css";
import type { Tree, TreeNode } from "./model";

export type ParseResult =
  { ok: true; tree: Tree } | { ok: false; line: number | null; message: string };

/** The format a file is shown as a tree in, by name; null when it has no tree. */
export function treeFormatOf(
  name: string,
): "json" | "jsonc" | "jsonl" | "yaml" | "toml" | "css" | null {
  const n = name.toLowerCase();
  if (/\.(json|geojson|webmanifest)$/.test(n)) return "json";
  if (/\.jsonc$/.test(n)) return "jsonc";
  if (/\.(jsonl|ndjson)$/.test(n)) return "jsonl";
  if (/\.ya?ml$/.test(n)) return "yaml";
  if (/\.toml$/.test(n)) return "toml";
  if (/\.css$/.test(n)) return "css";
  return null;
}

/** The format's name in a notice. */
export const FORMAT_NAMES = {
  json: "JSON",
  jsonc: "JSON",
  jsonl: "JSON Lines",
  yaml: "YAML",
  toml: "TOML",
  css: "CSS",
} as const;

/** The last few parses, so a tab switch (the view remounts) does not parse a large file again (F-T-M4-11-09). */
const cache = new Map<string, { text: string; result: ParseResult }>();
const CACHED = 4;

/** Parses `text` as the tree format of `name` (cached by name and text). */
export function parseStructured(name: string, text: string): ParseResult {
  const hit = cache.get(name);
  if (hit && hit.text === text) {
    cache.delete(name);
    cache.set(name, hit);
    return hit.result;
  }
  const result = parseUncached(name, text);
  cache.delete(name);
  cache.set(name, { text, result });
  if (cache.size > CACHED) cache.delete(cache.keys().next().value!);
  return result;
}

function parseUncached(name: string, text: string): ParseResult {
  const format = treeFormatOf(name);
  switch (format) {
    case "json": {
      // Many `.json` files have comments (tsconfig.json, .vscode/settings.json): read them as JSONC when strict JSON
      // fails; a file that is neither shows the strict error (F-T-M4-11-05).
      const strict = parseJson(text);
      if (strict.ok) return strict;
      const lenient = parseJson(text, true);
      return lenient.ok ? lenient : strict;
    }
    case "jsonc":
      return parseJson(text, true);
    case "jsonl":
      return parseJsonLines(text);
    case "yaml":
      return parseYaml(text);
    case "toml":
      return parseToml(text);
    case "css":
      return { ok: true, tree: parseCss(text) };
    default:
      return { ok: false, line: null, message: "not a structured file" };
  }
}

class JsonError extends Error {
  constructor(
    message: string,
    readonly pos: number,
  ) {
    super(message);
  }
}

/** Deeper nesting is refused rather than risking the call stack. */
const MAX_DEPTH = 1000;

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const PLAIN = /[^"\\\u0000-\u001f]*/y;

/** One JSON value at `text[pos]` as a node; `lineAt` gives lines. */
function jsonParser(text: string, comments: boolean, lineAt: (pos: number) => number) {
  let pos = 0;
  const fail = (message: string, at = pos): never => {
    throw new JsonError(message, at);
  };
  const ws = () => {
    for (;;) {
      const c = text.charCodeAt(pos);
      if (c === 32 || c === 10 || c === 13 || c === 9) pos++;
      else if (comments && c === 47 && text[pos + 1] === "/") {
        const end = text.indexOf("\n", pos);
        pos = end < 0 ? text.length : end;
      } else if (comments && c === 47 && text[pos + 1] === "*") {
        const end = text.indexOf("*/", pos + 2);
        if (end < 0) fail("unterminated comment");
        pos = end + 2;
      } else return;
    }
  };
  const string = (): string => {
    const start = pos;
    pos++; // "
    let out = "";
    for (;;) {
      PLAIN.lastIndex = pos;
      PLAIN.exec(text);
      out += text.slice(pos, PLAIN.lastIndex);
      pos = PLAIN.lastIndex;
      const c = text[pos];
      if (c === '"') {
        pos++;
        return out;
      }
      if (c === undefined) fail("unterminated string", start);
      if (c !== "\\") fail("control character in a string");
      const e = text[pos + 1];
      const simple: Record<string, string> = {
        '"': '"',
        "\\": "\\",
        "/": "/",
        b: "\b",
        f: "\f",
        n: "\n",
        r: "\r",
        t: "\t",
      };
      if (e !== undefined && e in simple) {
        out += simple[e];
        pos += 2;
      } else if (e === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(pos + 2, pos + 6))) {
        out += String.fromCharCode(parseInt(text.slice(pos + 2, pos + 6), 16));
        pos += 6;
      } else fail("invalid escape in a string");
    }
  };
  const value = (key: string | number, depth: number): TreeNode => {
    if (depth > MAX_DEPTH) fail("nested too deeply");
    ws();
    const line = lineAt(pos);
    const c = text[pos];
    if (c === "{" || c === "[") {
      const object = c === "{";
      const children: TreeNode[] = [];
      pos++;
      ws();
      const close = object ? "}" : "]";
      if (text[pos] === close) {
        pos++;
        return { key, type: object ? "object" : "array", children, line };
      }
      for (;;) {
        ws();
        if (object) {
          if (text[pos] !== '"') fail("expected a key in double quotes");
          const k = string();
          ws();
          if (text[pos] !== ":") fail("expected ':' after a key");
          pos++;
          children.push(value(k, depth + 1));
        } else {
          children.push(value(children.length, depth + 1));
        }
        ws();
        if (text[pos] === ",") {
          pos++;
          ws();
          if (comments && text[pos] === close) {
            pos++;
            break;
          }
          continue;
        }
        if (text[pos] === close) {
          pos++;
          break;
        }
        fail(text[pos] === undefined ? `missing '${close}'` : `expected ',' or '${close}'`);
      }
      return { key, type: object ? "object" : "array", children, line };
    }
    if (c === '"') return { key, type: "string", value: string(), line };
    if (c === "-" || (c !== undefined && c >= "0" && c <= "9")) {
      NUMBER.lastIndex = pos;
      const m = NUMBER.exec(text);
      if (!m) fail("invalid number");
      pos = NUMBER.lastIndex;
      return { key, type: "number", value: m![0], line };
    }
    for (const [word, type] of [
      ["true", "boolean"],
      ["false", "boolean"],
      ["null", "null"],
    ] as const) {
      if (text.startsWith(word, pos)) {
        pos += word.length;
        return { key, type, value: word, line };
      }
    }
    return fail(c === undefined ? "unexpected end of the file" : `unexpected '${c}'`);
  };
  return {
    document(): TreeNode {
      const v = value("", 0);
      ws();
      if (pos < text.length) fail("unexpected text after the value");
      return v;
    },
  };
}

const asRoot = (node: TreeNode): TreeNode =>
  node.children ? node : { key: "", type: "array", children: [{ ...node, key: 0 }] };

/** JSON (with `comments`: JSONC, also trailing commas). A scalar document shows as one row. */
export function parseJson(text: string, comments = false): ParseResult {
  // A leading byte order mark is not part of the value (it is on line 1, so the lines are the same).
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const lineAt = lineIndex(body);
  try {
    return {
      ok: true,
      tree: { kind: "data", root: asRoot(jsonParser(body, comments, lineAt).document()) },
    };
  } catch (e) {
    if (e instanceof JsonError) return { ok: false, line: lineAt(e.pos), message: e.message };
    throw e;
  }
}

/** JSON Lines: each non-empty line one value, numbered by its line. */
export function parseJsonLines(text: string): ParseResult {
  const children: TreeNode[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\r$/, "").replace(i === 0 ? /^\uFEFF/ : /^$/, "");
    if (line.trim() === "") continue;
    try {
      const node = jsonParser(line, false, () => i + 1).document();
      children.push({ ...node, key: children.length, line: i + 1 });
    } catch (e) {
      if (e instanceof JsonError) return { ok: false, line: i + 1, message: e.message };
      throw e;
    }
  }
  return { ok: true, tree: { kind: "data", root: { key: "", type: "array", children } } };
}

/** YAML; several documents in one file become a list of documents. */
export function parseYaml(text: string): ParseResult {
  const counter = new LineCounter();
  // Source tokens: numbers are shown as written (`1.0`, `0x1F`, large integers), as for JSON.
  const docs = parseAllDocuments(text, {
    lineCounter: counter,
    prettyErrors: false,
    keepSourceTokens: true,
  });
  const all = Array.isArray(docs) ? docs : [];
  for (const d of all) {
    const err = d.errors[0];
    if (err) {
      return {
        ok: false,
        line: counter.linePos(err.pos[0]).line,
        message: err.message.split("\n")[0]!.replace(/ at line \d+, column \d+:?$/, ""),
      };
    }
  }
  const lineOf = (n: { range?: [number, number, number] | null } | null | undefined) =>
    n?.range ? counter.linePos(n.range[0]).line : undefined;
  const node = (key: string | number, n: unknown, depth: number): TreeNode => {
    const line = lineOf(n as YamlNode);
    if (depth > MAX_DEPTH) return { key, type: "string", value: "…", line };
    if (isMap(n)) {
      return {
        key,
        type: "object",
        line,
        children: n.items.filter(isPair).map((p) => {
          const k = isScalar(p.key) ? String(p.key.value) : String(p.key);
          const child = node(k, p.value, depth + 1);
          return child.line === undefined ? { ...child, line: lineOf(p.key as YamlNode) } : child;
        }),
      };
    }
    if (isSeq(n))
      return { key, type: "array", line, children: n.items.map((v, i) => node(i, v, depth + 1)) };
    if (isAlias(n)) return { key, type: "alias", value: `*${n.source}`, line };
    if (isScalar(n)) {
      const written = n.srcToken && "source" in n.srcToken ? n.srcToken.source : undefined;
      if ((typeof n.value === "number" || typeof n.value === "bigint") && written !== undefined)
        return { key, type: "number", value: written, ...(line === undefined ? {} : { line }) };
      return scalar(key, n.value, line);
    }
    return { key, type: "null", value: "null", line };
  };
  if (all.length === 1)
    return { ok: true, tree: { kind: "data", root: asRoot(node("", all[0]!.contents, 0)) } };
  return {
    ok: true,
    tree: {
      kind: "data",
      root: { key: "", type: "array", children: all.map((d, i) => node(i, d.contents, 1)) },
    },
  };
}

/** A plain JavaScript value as a node (YAML scalars, TOML). */
function scalar(key: string | number, v: unknown, line?: number): TreeNode {
  const at = line === undefined ? {} : { line };
  if (v === null || v === undefined) return { key, type: "null", value: "null", ...at };
  if (typeof v === "boolean") return { key, type: "boolean", value: String(v), ...at };
  if (typeof v === "number" || typeof v === "bigint")
    return { key, type: "number", value: String(v), ...at };
  if (v instanceof TomlDate) return { key, type: "date", value: v.toISOString(), ...at };
  if (v instanceof Date) return { key, type: "date", value: v.toISOString(), ...at };
  return { key, type: "string", value: String(v), ...at };
}

function fromValue(key: string | number, v: unknown): TreeNode {
  if (Array.isArray(v)) return { key, type: "array", children: v.map((x, i) => fromValue(i, x)) };
  if (typeof v === "object" && v !== null && !(v instanceof Date)) {
    return {
      key,
      type: "object",
      children: Object.entries(v as Record<string, unknown>).map(([k, x]) => fromValue(k, x)),
    };
  }
  return scalar(key, v);
}

/** TOML: tables as objects; no lines are known (the parser gives none). */
export function parseToml(text: string): ParseResult {
  try {
    return {
      ok: true,
      tree: {
        kind: "data",
        root: fromValue("", parseTomlText(text, { integersAsBigInt: "asNeeded" })),
      },
    };
  } catch (e) {
    if (e instanceof TomlError) {
      return {
        ok: false,
        line: e.line,
        message: e.message.split("\n")[0]!.replace(/^Invalid TOML document: /, ""),
      };
    }
    throw e;
  }
}
