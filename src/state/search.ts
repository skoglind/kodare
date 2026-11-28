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
