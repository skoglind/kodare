// Where the user was in an editor: the selection, the folds and the find panel, small enough for
// project.json. Never the file's text. Free of CodeMirror, which loads after the first paint
// (ui/documents/editorPlace.ts reads and shows it).
import { isRecord } from "./keptView";

export interface EditorPlace {
  /** Line (1-based) and column of the anchor, then of the head. */
  sel: [number, number, number, number];
  /** Offsets, in a text of `size` characters: another text has none. */
  folds?: [number, number][];
  size?: number;
  /** Set while the find panel is open. */
  find?: { search: string; replace: string; options: string };
}

export const MAX_FOLDS = 200;
export const MAX_FIND = 1000;
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** Untrusted: anything that does not fit is left out; null when the selection does not. */
export function editorPlace(saved: unknown): EditorPlace | null {
  if (!isRecord(saved)) return null;
  const { sel, folds, size, find } = saved;
  if (!Array.isArray(sel) || sel.length !== 4 || !sel.every(isCount)) return null;
  const place: EditorPlace = { sel: sel as EditorPlace["sel"] };
  if (Array.isArray(folds) && isCount(size)) {
    place.size = size;
    place.folds = folds
      .slice(0, MAX_FOLDS)
      .filter(
        (f): f is [number, number] =>
          Array.isArray(f) && f.length === 2 && f.every(isCount) && f[0]! < f[1]! && f[1]! <= size,
      );
  }
  if (isRecord(find)) {
    const { search, replace, options } = find;
    const short = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_FIND;
    if (short(search) && short(replace) && short(options))
      place.find = { search, replace, options };
  }
  return place;
}
