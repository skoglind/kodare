// Search mode of the Explorer (REQ-SRCH-01, -03, -04; AC-M3-38): the hits shown as the tree filtered to the folders
// that contain them — every such folder expanded — with one row per hit under its folder, in the tree's order
// (folders first, then case-insensitively by name, as the backend lists them; a file's hits by line).
import type { SearchHit } from "../ipc/types";
import { shownName } from "./wirePath";

/** A query runs once it has this many characters (REQ-SRCH-03). */
export const MIN_QUERY = 2;
/** The search starts this long after the last keystroke. */
export const DEBOUNCE_MS = 250;

export type SearchItem =
  | { kind: "dir"; key: string; path: string; name: string; depth: number }
  | { kind: "hit"; key: string; hit: SearchHit; name: string; depth: number };

interface Folder {
  dirs: Map<string, Folder>;
  files: Map<string, SearchHit[]>;
}

const folder = (): Folder => ({ dirs: new Map(), files: new Map() });

/** A wire path component as shown text (wirePath.ts). */
export const componentName = shownName;

const byName = (a: string, b: string) => {
  const x = componentName(a).toLowerCase();
  const y = componentName(b).toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/** The rows of search mode for `hits` (in any order). */
export function searchItems(hits: readonly SearchHit[]): SearchItem[] {
  const root = folder();
  for (const hit of hits) {
    const parts = hit.path.split("/");
    const file = parts.pop()!;
    let at = root;
    for (const p of parts) {
      let next = at.dirs.get(p);
      if (!next) at.dirs.set(p, (next = folder()));
      at = next;
    }
    const list = at.files.get(file);
    if (list) list.push(hit);
    else at.files.set(file, [hit]);
  }
  const items: SearchItem[] = [];
  const add = (f: Folder, prefix: string, depth: number) => {
    for (const name of [...f.dirs.keys()].sort(byName)) {
      const path = prefix + name;
      items.push({ kind: "dir", key: `d:${path}`, path, name: componentName(name), depth });
      add(f.dirs.get(name)!, `${path}/`, depth + 1);
    }
    for (const name of [...f.files.keys()].sort(byName)) {
      const fileHits = [...f.files.get(name)!].sort((a, b) => a.line - b.line);
      for (const hit of fileHits) {
        items.push({
          kind: "hit",
          key: `h:${hit.path}:${hit.line}`,
          hit,
          name: componentName(name),
          depth,
        });
      }
    }
  };
  add(root, "", 0);
  return items;
}

/** A snippet split into plain and highlighted parts, with an ellipsis where the line was cut. */
export function snippetParts(hit: SearchHit): { text: string; match: boolean }[] {
  const parts: { text: string; match: boolean }[] = [];
  let at = 0;
  for (const [start, end] of [...hit.highlights].sort((a, b) => a[0] - b[0])) {
    if (start < at) continue;
    if (start > at) parts.push({ text: hit.snippet.slice(at, start), match: false });
    parts.push({ text: hit.snippet.slice(start, end), match: true });
    at = end;
  }
  if (at < hit.snippet.length) parts.push({ text: hit.snippet.slice(at), match: false });
  if (hit.cutStart) parts.unshift({ text: "…", match: false });
  if (hit.cutEnd) parts.push({ text: "…", match: false });
  return parts;
}

/** Whether a query is long enough to run. */
export const runnable = (query: string): boolean => query.trim().length >= MIN_QUERY;

// Unsaved text (T-INV-65, DOC-29): the backend searches the files on disk; an open document with unsaved changes is
// searched here, in its tab's text, with the backend's rules (wildcards, case-insensitive, one hit per line, the
// snippet window), and its hits replace the disk's hits of that file.

/** An open document's unsaved text. */
export interface UnsavedText {
  path: string;
  text: string;
}

/** Most hits taken from unsaved text in one search (the backend's own cap, `search::MAX_HITS`). */
export const MAX_UNSAVED_HITS = 1_000;
/** Characters of a snippet (`search::SNIPPET_CHARS`). */
const SNIPPET_CHARS = 200;

/** A literal character in a `u` regex: only syntax characters may (and must) be escaped there. */
const escapeChar = (c: string) => c.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/**
 * The matcher for `query` as the backend builds it (`search::wildcard_regex`, `compile`): every character literal but
 * `*` (any run, shortest first) and `?` (one character), case-insensitive; null for a query that would match an empty
 * string (only `*`). Neither wildcard matches a line break, so a match stays on its line.
 */
export function queryRegExp(query: string): RegExp | null {
  let source = "";
  for (const c of query)
    source += c === "*" ? "[^\\r\\n]*?" : c === "?" ? "[^\\r\\n]" : escapeChar(c);
  const re = new RegExp(source, "giu");
  return re.test("") ? null : re;
}

/** The lines of `text` with CodeMirror's breaks (`\r\n`, `\r`, `\n`), as the backend counts them. */
const linesOf = (text: string): string[] => text.split(/\r\n|\r|\n/);

/** The UTF-16 offset up to `n` code points before `at` in `line`, and how many code points that was. */
function stepBack(line: string, at: number, n: number): [number, number] {
  let pos = at;
  let taken = 0;
  while (taken < n && pos > 0) {
    const low = line.charCodeAt(pos - 1);
    pos -= low >= 0xdc00 && low <= 0xdfff && pos >= 2 ? 2 : 1;
    taken += 1;
  }
  return [pos, taken];
}

/** The UTF-16 offset up to `n` code points after `at` in `line`, and how many code points that was. */
function stepForward(line: string, at: number, n: number): [number, number] {
  let pos = at;
  let taken = 0;
  while (taken < n && pos < line.length) {
    pos += (line.codePointAt(pos) ?? 0) > 0xffff ? 2 : 1;
    taken += 1;
  }
  return [pos, taken];
}

const codePoints = (s: string): number => [...s].length;

/** The hit for `line` (0-based `index`), as `search::hit_in_line` makes it; null when the query does not match. */
export function hitInLine(re: RegExp, path: string, index: number, line: string): SearchHit | null {
  re.lastIndex = 0;
  const first = re.exec(line);
  if (!first) return null;
  const start = first.index;
  const end = start + first[0].length;
  const matchChars = Math.min(codePoints(first[0]), SNIPPET_CHARS);
  let from: number;
  let to: number;
  if (matchChars === SNIPPET_CHARS) {
    // The match alone fills the snippet.
    from = start;
    to = stepForward(line, start, SNIPPET_CHARS)[0];
  } else {
    const budget = SNIPPET_CHARS - matchChars;
    const before = stepBack(line, start, budget)[1];
    const after = stepForward(line, end, budget)[1];
    const takeBefore = Math.min(
      Math.max(Math.min(before, Math.floor(budget / 2)), budget - after),
      before,
    );
    const takeAfter = Math.min(budget - takeBefore, after);
    from = stepBack(line, start, takeBefore)[0];
    to = stepForward(line, end, takeAfter)[0];
  }
  const snippet = line.slice(from, to);
  const highlights: [number, number][] = [];
  // `matchAll` starts where the last match ended (its copy keeps `lastIndex`).
  re.lastIndex = 0;
  for (const m of snippet.matchAll(re)) {
    if (m[0].length > 0) highlights.push([m.index, m.index + m[0].length]);
  }
  return {
    path,
    line: index + 1,
    column: [start, end],
    snippet,
    highlights,
    cutStart: from > 0,
    cutEnd: to < line.length,
  };
}

/**
 * The hits of `query` in open documents' unsaved text (at most `limit` in all), by path. A document whose text has no
 * hit is in the map too, with none: its file's disk hits are stale.
 */
export function searchUnsaved(
  query: string,
  docs: readonly UnsavedText[],
  limit = MAX_UNSAVED_HITS,
): Map<string, SearchHit[]> {
  const out = new Map<string, SearchHit[]>();
  const re = queryRegExp(query);
  let left = limit;
  for (const { path, text } of docs) {
    const hits: SearchHit[] = [];
    out.set(path, hits);
    if (!re) continue;
    const lines = linesOf(text);
    for (let i = 0; i < lines.length && left > 0; i++) {
      const hit = hitInLine(re, path, i, lines[i]!);
      if (hit) {
        hits.push(hit);
        left -= 1;
      }
    }
  }
  return out;
}

/** The disk's hits, with those of files open with unsaved changes replaced by the hits in their text. */
export function mergeUnsaved(
  disk: readonly SearchHit[],
  unsaved: ReadonlyMap<string, readonly SearchHit[]>,
): SearchHit[] {
  if (unsaved.size === 0) return disk as SearchHit[];
  return [...disk.filter((h) => !unsaved.has(h.path)), ...[...unsaved.values()].flat()];
}
