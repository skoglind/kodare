import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { docOf, keptLineBreaks, setBase, writtenText } from "./lineBreaks";

function editor(raw: string) {
  let state = EditorState.create({ doc: docOf(raw), extensions: [history(), keptLineBreaks(raw)] });
  const dispatch = (spec: TransactionSpec) => (state = state.update(spec).state);
  const command = (cmd: typeof undo) =>
    cmd({ state, dispatch: (tr) => (state = tr.state) }) || expect.fail("nothing to do");
  return {
    get state() {
      return state;
    },
    edit: (from: number, insert: string, to = from) =>
      dispatch({ changes: { from, to, insert }, annotations: isolateHistory.of("full") }),
    dispatch,
    undo: () => command(undo),
    redo: () => command(redo),
    written: () => writtenText(state),
  };
}

describe("the break of a new line", () => {
  it.each([
    ["a\r\nb\r\n", "\r\n"],
    ["a\nb", "\n"],
    ["a\rb\r", "\r"],
    ["no line break", "\n"],
    ["a\r\nb\nc\n", "\n"],
    ["a\r\nb\nc", "\r\n"],
    ["a\nb\r\nc", "\n"],
  ])("in %j is the most common one, the first on a tie, LF without any", (raw, want) => {
    const e = editor(raw);
    e.edit(e.state.doc.length, "\n");
    expect(e.written()).toBe(raw + want);
  });
});

describe("keptLineBreaks / writtenText", () => {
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
