import type { SearchHit } from "../ipc/types";
import { shownName } from "./wirePath";

const MIN_QUERY = 2;
export const DEBOUNCE_MS = 250;

export type SearchItem =
  | { kind: "dir"; key: string; path: string; name: string; depth: number }
  | { kind: "hit"; key: string; hit: SearchHit; name: string; depth: number };

interface Folder {
  dirs: Map<string, Folder>;
  files: Map<string, SearchHit[]>;
}

const folder = (): Folder => ({ dirs: new Map(), files: new Map() });

const componentName = shownName;

const byName = (a: string, b: string) => {
  const x = componentName(a).toLowerCase();
  const y = componentName(b).toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/** In the tree's order: folders first, then case-insensitively by name; a file's hits by line. */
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

/** One letter or digit finds too much; one sign is often looked for. */
export const runnable = (query: string): boolean =>
  query.trim().length >= MIN_QUERY || /^\s*[^\p{L}\p{N}\s]\s*$/u.test(query);
