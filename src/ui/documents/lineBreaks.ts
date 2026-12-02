// Line breaks kept per line (T-INV-15, BUG-01): CodeMirror splits a text on \r\n, \r and \n and forgets which one
// ended each line. The editor state keeps the text as loaded (its "base") and the changes made since; the text handed
// back writes every line break that is still the base's own with the base's character(s), and only new breaks with the
// file's dominant one. A mixed file (CRLF + LF) or a CR-only one is not rewritten by an edit elsewhere, and undoing
// back to the loaded text gives exactly the loaded text again (the tab is clean).
import {
  ChangeSet,
  StateEffect,
  StateField,
  Text,
  type EditorState,
  type Extension,
} from "@codemirror/state";

export type LineBreak = "\r\n" | "\n" | "\r";

const BREAK = /\r\n|\r|\n/g;

interface Base {
  /** The text as the file has it. */
  raw: string;
  /** Its lines, as the editor holds them. */
  doc: Text;
  /** The break after each line but the last. */
  breaks: LineBreak[];
  /** The break new lines get: the most common one (the first seen on a tie; "\n" without any). */
  dominant: LineBreak;
  /** Every break is `dominant` (the common case: joining the lines with it is enough). */
  uniform: boolean;
}

interface Kept {
  base: Base;
  /** From `base.doc` to the current document. */
  changes: ChangeSet;
}

/** The document of `raw` as CodeMirror splits it. */
export const docOf = (raw: string): Text => Text.of(raw.split(BREAK));

/** The break new lines of `raw` get (see `Base.dominant`). */
export function dominantBreak(raw: string): LineBreak {
  return baseOf(raw, null).dominant;
}

function baseOf(raw: string, doc: Text | null): Base {
  const breaks = (raw.match(BREAK) ?? []) as LineBreak[];
  const count = new Map<LineBreak, number>();
  let dominant: LineBreak = breaks[0] ?? "\n";
  for (const b of breaks) {
    const n = (count.get(b) ?? 0) + 1;
    count.set(b, n);
    if (n > count.get(dominant)!) dominant = b;
  }
  return {
    raw,
    doc: doc ?? docOf(raw),
    breaks,
    dominant,
    uniform: count.size <= 1,
  };
}

/** The store's text replaced the document (a reload): it becomes the new base. Dispatched with the change to it. */
export const setBase = StateEffect.define<string>();

const kept = StateField.define<Kept>({
  create: (state) => ({
    base: baseOf(state.doc.toString(), state.doc),
    changes: ChangeSet.empty(state.doc.length),
  }),
  update(value, tr) {
    for (const e of tr.effects)
      if (e.is(setBase))
        return { base: baseOf(e.value, tr.newDoc), changes: ChangeSet.empty(tr.newDoc.length) };
    return tr.docChanged ? { base: value.base, changes: value.changes.compose(tr.changes) } : value;
  },
});

/** Keeps the line breaks of `raw`, the text the state's document was made from (`docOf(raw)`). */
export const keptLineBreaks = (raw: string): Extension =>
  kept.init((state) => ({
    base: baseOf(raw, state.doc),
    changes: ChangeSet.empty(state.doc.length),
  }));

/** The text as the file writes it: untouched breaks as loaded, new ones with the dominant break. */
export function writtenText(state: EditorState): string {
  const { base, changes } = state.field(kept);
  const doc = state.doc;
  if (changes.empty || (doc.length === base.doc.length && doc.eq(base.doc))) return base.raw;
  if (base.uniform) return doc.sliceString(0, undefined, base.dominant);
  // The unchanged stretches, in order: where each starts in the base and in the document, and its length.
  const gaps: { a: number; b: number; length: number }[] = [];
  changes.iterGaps((a, b, length) => gaps.push({ a, b, length }));
  const out: string[] = [];
  let g = 0;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    out.push(line.text);
    if (n === doc.lines) break;
    // The break occupies [at, at + 1) of the document; it is the base's own when an unchanged stretch holds it.
    const at = line.to;
    while (g < gaps.length && gaps[g]!.b + gaps[g]!.length <= at) g++;
    const gap = gaps[g];
    const own =
      gap && gap.b <= at ? base.breaks[base.doc.lineAt(gap.a + at - gap.b).number - 1] : undefined;
    out.push(own ?? base.dominant);
  }
  return out.join("");
}
