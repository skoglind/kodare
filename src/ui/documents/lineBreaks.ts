// CodeMirror forgets which break ended each line. The state keeps the text as loaded (its "base")
// and the changes since: untouched breaks are written as they were, new ones with the dominant one.
import {
  ChangeSet,
  StateEffect,
  StateField,
  Text,
  type EditorState,
  type Extension,
} from "@codemirror/state";
import { dominantBreak, type LineBreak } from "../../state/whitespace";

const BREAK = /\r\n|\r|\n/g;

interface Base {
  raw: string;
  doc: Text;
  /** The break after each line but the last. */
  breaks: LineBreak[];
  dominant: LineBreak;
  /** Every break is `dominant`: joining the lines with it is enough. */
  uniform: boolean;
}

interface Kept {
  base: Base;
  /** From `base.doc` to the current document. */
  changes: ChangeSet;
}

export const docOf = (raw: string): Text => Text.of(raw.split(BREAK));

function baseOf(raw: string, doc: Text | null): Base {
  const breaks = (raw.match(BREAK) ?? []) as LineBreak[];
  const dominant = dominantBreak(breaks);
  return {
    raw,
    doc: doc ?? docOf(raw),
    breaks,
    dominant,
    uniform: breaks.every((b) => b === dominant),
  };
}

/** Dispatched with the change to the reloaded text. */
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

/** `raw` is the text the state's document was made from (`docOf(raw)`). */
export const keptLineBreaks = (raw: string): Extension =>
  kept.init((state) => ({
    base: baseOf(raw, state.doc),
    changes: ChangeSet.empty(state.doc.length),
  }));

export function writtenText(state: EditorState): string {
  const { base, changes } = state.field(kept);
  const doc = state.doc;
  if (changes.empty || (doc.length === base.doc.length && doc.eq(base.doc))) return base.raw;
  if (base.uniform) return doc.sliceString(0, undefined, base.dominant);
  // The unchanged stretches, in order: where each starts in the base and in the document, and its
  // length.
  const gaps: { a: number; b: number; length: number }[] = [];
  changes.iterGaps((a, b, length) => gaps.push({ a, b, length }));
  const out: string[] = [];
  let g = 0;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    out.push(line.text);
    if (n === doc.lines) break;
    // The break occupies [at, at + 1) of the document; it is the base's own when an unchanged
    // stretch holds it.
    const at = line.to;
    while (g < gaps.length && gaps[g]!.b + gaps[g]!.length <= at) g++;
    const gap = gaps[g];
    const own =
      gap && gap.b <= at ? base.breaks[base.doc.lineAt(gap.a + at - gap.b).number - 1] : undefined;
    out.push(own ?? base.dominant);
  }
  return out.join("");
}
