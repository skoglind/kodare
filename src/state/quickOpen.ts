// Paths missing a query character are rejected by a character mask. Of the rest, several alignments
// are scored and the best kept: windows from the first query character's occurrences, matched
// forward and tightened by a backward scan. Matches in the file name rank above those partly in it,
// then directory-only ones.

interface QuickOpenItem {
  index: number;
  path: string;
  score: number;
  /** UTF-16 units, ascending. */
  positions: number[];
  recent: boolean;
}

/** The lower-cased paths have the same length as the paths. */
export interface PreparedList {
  paths: readonly string[];
  lower: string[];
  nameStart: number[];
  masks: Uint32Array;
}

const QUICK_OPEN_MAX = 200;
export const RECENTS_MAX = 50;
/** Alignments tried per path. */
const MAX_STARTS = 6;
/** Paths whose best alignment is searched; the rest are ranked by their first one. */
const REFINED = 1000;

/** Keeps a character whose lower case has another length ("İ"), so positions stay. */
function lowerSameLength(s: string): string {
  const lower = s.toLowerCase();
  if (lower.length === s.length) return lower;
  let out = "";
  for (const ch of s) {
    const l = ch.toLowerCase();
    out += l.length === ch.length ? l : ch;
  }
  return out;
}

/** A bit per letter and digit; anything else shares one bit. */
function maskOf(s: string): number {
  let m = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 97 && c <= 122) m |= 1 << (c - 97);
    else if (c >= 48 && c <= 57) m |= 1 << 26;
    else m |= 1 << 27;
  }
  return m >>> 0;
}

export function prepare(paths: readonly string[]): PreparedList {
  const lower = paths.map(lowerSameLength);
  return {
    paths,
    lower,
    nameStart: paths.map((p) => p.lastIndexOf("/") + 1),
    masks: Uint32Array.from(lower, maskOf),
  };
}

/** `name:42` or `name:42:7`; `name:` and `name:x` keep the colon in the query. */
export function parseQuery(input: string): { query: string; line: number | null } {
  const m = /^(.*?)\s*:\s*(\d+)(?:\s*:\s*\d+)?$/.exec(input.trim());
  if (m && m[1] !== "") return { query: m[1]!, line: Math.max(1, Number(m[2])) };
  return { query: input.trim(), line: null };
}

/** After `/ \ _ - .` or a space, or an ASCII lower → upper case change. */
function boundary(path: string, i: number): boolean {
  if (i === 0) return true;
  const prev = path.charCodeAt(i - 1);
  if (prev === 47 || prev === 92 || prev === 95 || prev === 45 || prev === 46 || prev === 32)
    return true;
  const c = path.charCodeAt(i);
  return prev >= 97 && prev <= 122 && c >= 65 && c <= 90;
}

/** Null when `q` does not fit. */
function windowFrom(lower: string, q: string, from: number): number[] | null {
  let qi = 0;
  let end = -1;
  for (let i = from; i < lower.length; i++) {
    if (lower.charCodeAt(i) === q.charCodeAt(qi) && ++qi === q.length) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const positions = new Array<number>(q.length);
  qi = q.length - 1;
  for (let i = end; i >= from && qi >= 0; i--) {
    if (lower.charCodeAt(i) === q.charCodeAt(qi)) positions[qi--] = i;
  }
  return positions;
}

function score(path: string, positions: number[], nameStart: number): number {
  let s = 0;
  let prev = -2;
  for (const p of positions) {
    s += 1;
    if (p === prev + 1) s += 5;
    if (boundary(path, p)) s += 8;
    if (p >= nameStart) s += 4;
    prev = p;
  }
  const first = positions[0]!;
  const last = positions[positions.length - 1]!;
  s -= (last - first + 1 - positions.length) * 0.5; // gaps
  if (first === nameStart) s += 2; // the match starts the file name
  s -= path.length * 0.01; // shorter paths first among equals
  return s;
}

/**
 * `score` with the tier on top for one alignment, without allocating. -Infinity when `q` does not
 * fit.
 */
function quickKey(path: string, lower: string, q: string, from: number, nameStart: number): number {
  const n = q.length;
  let qi = 0;
  let end = -1;
  let want = q.charCodeAt(0);
  for (let i = from; i < lower.length; i++) {
    if (lower.charCodeAt(i) === want) {
      if (++qi === n) {
        end = i;
        break;
      }
      want = q.charCodeAt(qi);
    }
  }
  if (end < 0) return -Infinity;
  let s = 0;
  let next = -2; // the position matched after this one (scanning backwards)
  let first = end;
  qi = n - 1;
  want = q.charCodeAt(qi);
  for (let i = end; i >= from && qi >= 0; i--) {
    if (lower.charCodeAt(i) !== want) continue;
    s += 1;
    if (next === i + 1) s += 5;
    if (boundary(path, i)) s += 8;
    if (i >= nameStart) s += 4;
    next = i;
    first = i;
    if (--qi >= 0) want = q.charCodeAt(qi);
  }
  s -= (end - first + 1 - n) * 0.5;
  if (first === nameStart) s += 2;
  s -= path.length * 0.01;
  const t = first >= nameStart ? 2 : end >= nameStart ? 1 : 0;
  return t * 1e6 + s;
}

/** Word starts holding `q[0]` first, then the first occurrence. */
function startsIn(path: string, lower: string, q0: number, from: number, out: number[]) {
  let first = -1;
  for (let i = from; i < lower.length && out.length < MAX_STARTS; i++) {
    if (lower.charCodeAt(i) !== q0) continue;
    if (first < 0) first = i;
    if (boundary(path, i)) out.push(i);
  }
  if (first >= 0 && !out.includes(first)) out.push(first);
}

function best(
  list: PreparedList,
  i: number,
  q: string,
): { positions: number[]; score: number } | null {
  const path = list.paths[i]!;
  const lower = list.lower[i]!;
  const nameStart = list.nameStart[i]!;
  const starts: number[] = [];
  startsIn(path, lower, q.charCodeAt(0), nameStart, starts);
  if (!windowFrom(lower, q, nameStart)) {
    starts.length = 0;
    startsIn(path, lower, q.charCodeAt(0), 0, starts);
  }
  let top: { positions: number[]; score: number } | null = null;
  for (const start of starts) {
    const positions = windowFrom(lower, q, start);
    if (!positions) continue;
    const s = score(path, positions, nameStart);
    if (!top || s > top.score) top = { positions, score: s };
  }
  return top;
}

/** Above any otherwise equal file. */
const RECENT_BONUS = 6;

/** 2: entirely in the file name, 1: partly, 0: directory only. */
const tier = (positions: number[], nameStart: number) =>
  positions[0]! >= nameStart ? 2 : positions[positions.length - 1]! >= nameStart ? 1 : 0;

/** An empty query lists recently opened files first. */
export function filterFiles(
  list: PreparedList,
  query: string,
  recents: readonly string[] = [],
  max = QUICK_OPEN_MAX,
): QuickOpenItem[] {
  const recentRank = new Map(recents.map((p, i) => [p, i]));
  const q = lowerSameLength(query.replace(/\s+/g, ""));
  if (q === "") {
    const head: QuickOpenItem[] = [];
    const tail: QuickOpenItem[] = [];
    for (let index = 0; index < list.paths.length; index++) {
      const path = list.paths[index]!;
      const rank = recentRank.get(path);
      if (rank !== undefined) head[rank] = { index, path, score: 0, positions: [], recent: true };
      else if (tail.length < max)
        tail.push({ index, path, score: 0, positions: [], recent: false });
    }
    return [...head.filter(Boolean), ...tail].slice(0, max);
  }
  // Phase 1: one cheap alignment per path; phase 2: the best of several only for the top candidates
  // and the recents.
  const qMask = maskOf(q);
  const candidates: number[] = [];
  const keys: number[] = [];
  for (let i = 0; i < list.paths.length; i++) {
    if ((list.masks[i]! & qMask) !== qMask) continue;
    const lower = list.lower[i]!;
    const nameStart = list.nameStart[i]!;
    const path = list.paths[i]!;
    let key = quickKey(path, lower, q, nameStart, nameStart);
    if (key === -Infinity) key = quickKey(path, lower, q, 0, nameStart);
    if (key === -Infinity) continue;
    candidates.push(i);
    keys.push(key);
  }
  let threshold = -Infinity;
  if (candidates.length > REFINED) {
    const sorted = Float64Array.from(keys).sort();
    threshold = sorted[sorted.length - REFINED]!;
  }
  const out: (QuickOpenItem & { tier: number })[] = [];
  candidates.forEach((i, c) => {
    const path = list.paths[i]!;
    const recent = recentRank.has(path);
    if (keys[c]! < threshold && !recent) return;
    const match = best(list, i, q);
    if (!match) return;
    out.push({
      index: i,
      path,
      positions: match.positions,
      recent,
      tier: tier(match.positions, list.nameStart[i]!),
      score: match.score + (recent ? RECENT_BONUS : 0),
    });
  });
  out.sort(
    (a, b) =>
      b.tier - a.tier || b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  return out.slice(0, max).map(({ tier: _, ...item }) => item);
}

export function touchRecent(recents: readonly string[], path: string): string[] {
  return [path, ...recents.filter((p) => p !== path)].slice(0, RECENTS_MAX);
}
