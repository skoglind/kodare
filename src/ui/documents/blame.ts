// Inline Git blame in the editor (user request 2026-11-27, D-097): the line with the caret ends with who last changed
// it, when and the commit's subject, in dimmed text set off to the right.
//
// The blame is of the file on disk. Edits after it was read move it with the text: lines an edit touched read
// "Uncommitted change" until the file is saved and read again.
import {
  ChangeSet,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
  type Extension,
  Text,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { BlameCommit } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";

/** A file's blame, as `git_blame` returns it, and the text (with "\n" breaks) it was read for. */
export interface BlameData {
  commits: BlameCommit[];
  /** Per line, an index into `commits`. */
  lines: number[];
  text: string;
}

/** Per editor line: an index into `commits`, or -1 for a line changed in the editor since. */
interface BlameState {
  commits: BlameCommit[];
  lines: number[];
}

/** Sets (or clears, with null) the blame; `text` is mapped onto the editor's current text. */
export const setBlame = StateEffect.define<BlameData | null>();

const EDITED = -1;
/** A line Git has no entry for (the empty line after a final line break). */
const NONE = -2;

/**
 * The per-line entries after `changes` (made to `before`, giving `after`): lines outside every change keep their
 * entry, the lines a change wrote into are EDITED.
 */
export function mapLines(
  lines: number[],
  before: Text,
  after: Text,
  changes: ChangeDesc,
): number[] {
  const out: number[] = [];
  let oldLine = 1; // the next old line to copy
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    const oldStart = before.lineAt(fromA).number;
    const newStart = after.lineAt(fromB).number;
    const lastOld = before.lineAt(toA);
    const lastNew = after.lineAt(toB);
    // A change that ends where a line starts (a whole line inserted or deleted) leaves that line as it was.
    const whole = toA === lastOld.from && toB === lastNew.from;
    const oldEnd = lastOld.number - (whole ? 1 : 0);
    const newEnd = lastNew.number - (whole ? 1 : 0);
    while (oldLine < oldStart && out.length < newStart - 1)
      out.push(lines[oldLine++ - 1] ?? EDITED);
    while (out.length < newEnd) out.push(EDITED);
    oldLine = Math.max(oldLine, oldEnd + 1);
  });
  while (out.length < after.lines) out.push(lines[oldLine++ - 1] ?? EDITED);
  return out;
}

/** The blame read for `data.text`, placed on the editor's `doc`. */
function place(data: BlameData, doc: Text): BlameState | null {
  if (data.lines.length === 0) return null;
  const a = data.text;
  const before = Text.of(a.split("\n"));
  const lines = data.lines.slice(0, before.lines);
  while (lines.length < before.lines) lines.push(NONE);
  const was = doc.toString();
  if (was === a) return { commits: data.commits, lines };
  // Edited while the blame was read: the one change between the two texts moves it.
  let start = 0;
  const shorter = Math.min(a.length, was.length);
  while (start < shorter && a.charCodeAt(start) === was.charCodeAt(start)) start++;
  let end = 0;
  while (
    end < shorter - start &&
    a.charCodeAt(a.length - 1 - end) === was.charCodeAt(was.length - 1 - end)
  )
    end++;
  const changes = ChangeSet.of(
    { from: start, to: a.length - end, insert: was.slice(start, was.length - end) },
    a.length,
  );
  return { commits: data.commits, lines: mapLines(lines, before, doc, changes) };
}

const field = StateField.define<BlameState | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setBlame)) value = e.value && place(e.value, tr.newDoc);
    if (value && tr.docChanged)
      value = {
        commits: value.commits,
        lines: mapLines(value.lines, tr.startState.doc, tr.newDoc, tr.changes),
      };
    return value;
  },
});

/** "just now", "5 minutes ago", "3 days ago", "2 months ago", "4 years ago". */
export function since(seconds: number, nowMs: number): string {
  const s = Math.max(0, Math.floor(nowMs / 1000 - seconds));
  const units: [number, string][] = [
    [365 * 86_400, "year"],
    [30 * 86_400, "month"],
    [7 * 86_400, "week"],
    [86_400, "day"],
    [3_600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    const n = Math.floor(s / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? "" : "s"} ago`;
  }
  return "just now";
}

/** The text shown after the caret's line, and its tooltip; null when the line has no blame. */
export function blameText(
  state: BlameState,
  line: number,
  nowMs: number,
): { text: string; title: string } | null {
  const i = state.lines[line - 1];
  if (i === undefined || i === NONE) return null;
  const c = i === EDITED ? null : state.commits[i];
  if (!c || c.uncommitted) return { text: "Uncommitted change", title: "Not committed yet" };
  // Git data: shown with hidden characters made visible (F-M13-S-09).
  const author = visible(c.author);
  const summary = visible(c.summary);
  const date = new Date(c.time * 1000).toLocaleString();
  return {
    text: `${author}, ${since(c.time, nowMs)} · ${summary}`,
    title: `${c.hash} · ${author} · ${date}\n${summary}`,
  };
}

class BlameWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly title: string,
  ) {
    super();
  }
  eq(other: BlameWidget) {
    return other.text === this.text && other.title === this.title;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-inline-blame";
    span.textContent = this.text;
    span.title = this.title;
    span.setAttribute("aria-hidden", "true");
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

function decorations(state: EditorState, nowMs: number): DecorationSet {
  const blame = state.field(field, false);
  if (!blame) return Decoration.none;
  const line = state.doc.lineAt(state.selection.main.head);
  const shown = blameText(blame, line.number, nowMs);
  if (!shown) return Decoration.none;
  return Decoration.set([
    Decoration.widget({ widget: new BlameWidget(shown.text, shown.title), side: 1 }).range(line.to),
  ]);
}

const theme = EditorView.baseTheme({
  ".cm-inline-blame": {
    marginLeft: "4em",
    color: "var(--muted)",
    opacity: "0.75",
    fontStyle: "italic",
    whiteSpace: "pre",
    userSelect: "none",
  },
});

/** The extension: the blame field and the caret line's text. `now` is for tests. */
export function inlineBlame(now: () => number = Date.now): Extension {
  return [
    field,
    EditorView.decorations.compute([field, "selection", "doc"], (state) =>
      decorations(state, now()),
    ),
    theme,
  ];
}
