// T-INV-15 (BUG-01) — line breaks kept per line: LF, CRLF, CR and mixes; open, edit, written text, undo → as loaded.
import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { docOf, dominantBreak, keptLineBreaks, setBase, writtenText } from "./lineBreaks";

function editor(raw: string) {
  let state = EditorState.create({ doc: docOf(raw), extensions: [history(), keptLineBreaks(raw)] });
  const dispatch = (spec: TransactionSpec) => (state = state.update(spec).state);
  const command = (cmd: typeof undo) =>
    cmd({ state, dispatch: (tr) => (state = tr.state) }) || expect.fail("nothing to do");
  return {
    get state() {
      return state;
    },
    /** Inserts `text` at `from` (replacing up to `to`), as typing or a paste does; one undo step each. */
    edit: (from: number, insert: string, to = from) =>
      dispatch({ changes: { from, to, insert }, annotations: isolateHistory.of("full") }),
    dispatch,
    undo: () => command(undo),
    redo: () => command(redo),
    written: () => writtenText(state),
  };
}

describe("dominantBreak", () => {
  it("is the most common break, the first one on a tie, LF without any", () => {
    expect(dominantBreak("a\r\nb\r\n")).toBe("\r\n");
    expect(dominantBreak("a\nb")).toBe("\n");
    expect(dominantBreak("a\rb\r")).toBe("\r");
    expect(dominantBreak("no line break")).toBe("\n");
    expect(dominantBreak("a\r\nb\nc\n")).toBe("\n");
    expect(dominantBreak("a\r\nb\nc")).toBe("\r\n");
    expect(dominantBreak("a\nb\r\nc")).toBe("\n");
  });
});

describe("keptLineBreaks / writtenText (T-INV-15, BUG-01)", () => {
  it.each([
    ["LF", "a\nb\nc\n", "a\nbX\nc\nnew\n"],
    ["CRLF", "a\r\nb\r\nc\r\n", "a\r\nbX\r\nc\r\nnew\r\n"],
    ["CR", "a\rb\rc\r", "a\rbX\rc\rnew\r"],
    ["CRLF + LF", "a\r\nb\nc\r\n", "a\r\nbX\nc\r\nnew\r\n"],
    ["LF + CR", "a\nb\rc\n", "a\nbX\rc\nnew\n"],
  ])(
    "%s: opens as loaded, edits keep untouched breaks, undo gives the loaded text",
    (_, raw, edited) => {
      const e = editor(raw);
      expect(e.state.doc.lines).toBe(4);
      expect(e.written()).toBe(raw);
      e.edit(3, "X"); // after "b"
      e.edit(e.state.doc.length, "new\n"); // a new line: the dominant break
      expect(e.written()).toBe(edited);
      e.undo();
      e.undo();
      expect(e.written()).toBe(raw);
      e.redo();
      e.redo();
      expect(e.written()).toBe(edited);
    },
  );

  it("a one-character edit of a mixed file changes only that line (BUG-01)", () => {
    const e = editor("a\r\nb\nc\r\n");
    e.edit(3, "X");
    expect(e.written()).toBe("a\r\nbX\nc\r\n");
  });

  it("a lone CR inside a line (a progress bar in a log) survives an edit elsewhere", () => {
    const e = editor("10%\r20%\r100%\ndone\n");
    e.edit(e.state.doc.line(4).to, "!");
    expect(e.written()).toBe("10%\r20%\r100%\ndone!\n");
  });

  it("edits in two places keep every break between them", () => {
    const raw = "1\r\n2\n3\r4\r\n5\n6";
    const e = editor(raw);
    e.edit(0, "x");
    e.edit(e.state.doc.length, "y");
    expect(e.written()).toBe("x1\r\n2\n3\r4\r\n5\n6y");
    e.undo();
    expect(e.written()).toBe("x1\r\n2\n3\r4\r\n5\n6");
  });

  it("a deleted line takes its break along; the others stay", () => {
    const e = editor("a\r\nb\nc\rd");
    e.edit(2, "", 4); // "b\n" — line 2 with its break
    expect(e.written()).toBe("a\r\nc\rd");
  });

  it("joining two lines and undoing restores the removed break", () => {
    const raw = "a\nb\r\nc\n";
    const e = editor(raw);
    e.edit(1, "", 2); // a + b
    expect(e.written()).toBe("ab\r\nc\n");
    e.undo();
    expect(e.written()).toBe(raw);
  });

  it("pasted text gets the dominant break, whatever its own", () => {
    const e = editor("a\r\nb\r\nc\n");
    e.edit(1, "\nx\ry\r\nz");
    expect(e.written()).toBe("a\r\nx\r\ny\r\nz\r\nb\r\nc\n");
  });

  it("typing the original text back makes it as loaded again", () => {
    const raw = "a\rb\nc";
    const e = editor(raw);
    e.edit(1, "", 2);
    e.edit(1, "\n");
    expect(e.written()).toBe(raw);
  });

  it("a new base (reloaded from disk) is kept from then on, its own breaks included", () => {
    const e = editor("a\nb\n");
    e.edit(0, "x");
    e.dispatch({ effects: setBase.of("xa\r\nb\n") }); // the same lines, other breaks
    expect(e.written()).toBe("xa\r\nb\n");
    e.edit(e.state.doc.length, "c");
    expect(e.written()).toBe("xa\r\nb\nc");
    e.dispatch({ changes: { from: 0, to: 1 }, effects: setBase.of("a\rb\nc") });
    expect(e.written()).toBe("a\rb\nc");
  });
});
