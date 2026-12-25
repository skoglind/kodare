// Tasks and decisions in Go to file, by number and by title. The files keep the order they have
// alone; what is typed decides where the tasks and decisions stand among them.
import { visible } from "../text/visible";

export interface FoundItem {
  id: string;
  /** The ID and the title, with hidden characters made visible. */
  text: string;
  /** What the row says about it. */
  state: string;
  open: boolean;
  archived: boolean;
}

export const itemText = (id: string, title: string | null): string =>
  title ? `${id} · ${visible(title)}` : id;

/** Rows shown at most: more words find fewer. */
const ITEMS_MAX = 50;
/** After one word that may be a file's name: this many files, then this many tasks and decisions. */
const FILES_FIRST = 8;
const ITEMS_FIRST = 5;

/** A bare number, also after `#`, `task` or `dec`. */
function numberIn(query: string): { kind: string | null; number: number } | null {
  const m = /^#?(?:(task|dec)[-\s]?)?(\d{1,6})$/i.exec(query);
  const number = Number(m?.[2] ?? 0);
  return m && number > 0 ? { kind: m[1]?.toUpperCase() ?? null, number } : null;
}

/** A folder, an extension or `:line`. */
const looksLikeFile = (query: string, line: number | null): boolean =>
  line !== null || /[\\/]|\.\w/.test(query);

interface FoundItems {
  /** Of the number typed. */
  exact: FoundItem[];
  /** With every word typed: the open ones first, the archived ones last, the newest first. */
  others: FoundItem[];
}

export function findItems(items: readonly FoundItem[], query: string): FoundItems {
  const q = query.trim();
  if (q.length < 2 && !/\d/.test(q)) return { exact: [], others: [] };
  const n = numberIn(q);
  const isExact = (id: string) =>
    n !== null &&
    Number(id.slice(id.indexOf("-") + 1)) === n.number &&
    (n.kind === null || id.startsWith(`${n.kind}-`));
  const words = q.toLowerCase().split(/\s+/);
  const exact: FoundItem[] = [];
  const others: FoundItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) continue;
    const text = item.text.toLowerCase();
    const hit = isExact(item.id);
    if (!hit && !words.every((w) => text.includes(w))) continue;
    seen.add(item.id);
    (hit ? exact : others).push(item);
  }
  const place = (i: FoundItem) => (i.archived ? 2 : i.open ? 0 : 1);
  const number = (i: FoundItem) => Number(i.id.slice(i.id.indexOf("-") + 1));
  others.sort((a, b) => place(a) - place(b) || number(b) - number(a));
  return { exact, others: others.slice(0, ITEMS_MAX) };
}

/** The rows in order; the files among them keep theirs. */
export function withItems<F>(
  files: readonly F[],
  { exact, others }: FoundItems,
  query: string,
  line: number | null,
): (F | FoundItem)[] {
  if (exact.length > 0) return [...exact, ...files, ...others];
  if (looksLikeFile(query, line)) return [...files, ...others];
  if (/\s/.test(query.trim())) return [...others, ...files];
  return [
    ...files.slice(0, FILES_FIRST),
    ...others.slice(0, ITEMS_FIRST),
    ...files.slice(FILES_FIRST),
    ...others.slice(ITEMS_FIRST),
  ];
}

/** UTF-16 units of `text` to mark. */
export function markedIn(text: string, query: string): number[] {
  const n = numberIn(query.trim());
  const lower = text.toLowerCase();
  const words = n ? [String(n.number)] : query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const at = new Set<number>();
  if (lower.length !== text.length) return [];
  for (const w of words) {
    const from = lower.indexOf(w);
    if (from >= 0) for (let i = 0; i < w.length; i++) at.add(from + i);
  }
  return [...at];
}
