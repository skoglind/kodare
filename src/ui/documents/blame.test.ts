// Inline blame (D-097): entries follow edits, the caret's line shows author, age and subject.
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import type { BlameCommit } from "../../ipc/types";
import { blameText, inlineBlame, mapLines, setBlame, since } from "./blame";

const NOW = Date.UTC(2026, 10, 27, 12);
const commit = (over: Partial<BlameCommit> = {}): BlameCommit => ({
  hash: "abcdef12",
  author: "Ann",
  time: NOW / 1000 - 3 * 86_400,
  summary: "Fix the thing",
  uncommitted: false,
  ...over,
});

function mapped(
  before: string,
  edit: { from: number; to?: number; insert?: string },
  lines: number[],
) {
  const state = EditorState.create({ doc: before });
  const tr = state.update({ changes: edit });
  return mapLines(lines, state.doc, tr.newDoc, tr.changes);
}

describe("mapLines", () => {
  it("keeps the lines outside an edit and marks the edited one", () => {
    expect(mapped("a\nb\nc", { from: 2, to: 3, insert: "B" }, [0, 1, 2])).toEqual([0, -1, 2]);
  });
  it("a whole line inserted or deleted leaves the next line's entry", () => {
    expect(mapped("a\nb\nc", { from: 2, insert: "new\n" }, [0, 1, 2])).toEqual([0, -1, 1, 2]);
    expect(mapped("a\nb\nc", { from: 2, to: 4 }, [0, 1, 2])).toEqual([0, 2]);
  });
  it("a line split in two marks both parts, joined lines one", () => {
    expect(mapped("ab\nc", { from: 1, insert: "\n" }, [0, 1])).toEqual([-1, -1, 1]);
    expect(mapped("a\nb\nc", { from: 1, to: 2 }, [0, 1, 2])).toEqual([-1, 2]);
  });
  it("several changes in one transaction", () => {
    const state = EditorState.create({ doc: "a\nb\nc\nd" });
    const tr = state.update({
      changes: [
        { from: 0, insert: "x" },
        { from: 6, insert: "y" },
      ],
    });
    expect(mapLines([0, 1, 2, 3], state.doc, tr.newDoc, tr.changes)).toEqual([-1, 1, 2, -1]);
  });
});

describe("blameText", () => {
  it("author, age and subject; uncommitted and edited lines say so", () => {
    const state = {
      commits: [commit(), commit({ uncommitted: true, hash: "" })],
      lines: [0, 1, -1],
    };
    expect(blameText(state, 1, NOW)?.text).toBe("Ann, 3 days ago · Fix the thing");
    expect(blameText(state, 1, NOW)?.title).toContain("abcdef12");
    expect(blameText(state, 2, NOW)?.text).toBe("Uncommitted change");
    expect(blameText(state, 3, NOW)?.text).toBe("Uncommitted change");
    expect(blameText(state, 4, NOW)).toBeNull();
  });
  it("hidden characters in Git data are made visible", () => {
    const state = { commits: [commit({ summary: "a‮b" })], lines: [0] };
    expect(blameText(state, 1, NOW)?.text).not.toContain("‮");
  });
  it("ages", () => {
    const s = NOW / 1000;
    expect(since(s - 10, NOW)).toBe("just now");
    expect(since(s - 60, NOW)).toBe("1 minute ago");
    expect(since(s - 2 * 3600, NOW)).toBe("2 hours ago");
    expect(since(s - 40 * 86_400, NOW)).toBe("1 month ago");
    expect(since(s - 800 * 86_400, NOW)).toBe("2 years ago");
  });
});

describe("inlineBlame in an editor", () => {
  let view: EditorView | null = null;
  afterEach(() => view?.destroy());

  const make = (doc: string) => {
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc, extensions: inlineBlame(() => NOW) }),
    });
    return view;
  };
  const shown = () => view!.dom.querySelector(".cm-inline-blame")?.textContent ?? null;

  it("shows the caret line's blame at its end and follows the caret and edits", () => {
    const v = make("one\ntwo\nthree");
    expect(shown()).toBeNull();
    v.dispatch({
      effects: setBlame.of({
        commits: [commit(), commit({ author: "Bo", summary: "Second" })],
        lines: [0, 1, 1],
        text: "one\ntwo\nthree",
      }),
    });
    expect(shown()).toBe("Ann, 3 days ago · Fix the thing");
    v.dispatch({ selection: { anchor: 5 } });
    expect(shown()).toBe("Bo, 3 days ago · Second");
    v.dispatch({ changes: { from: 0, insert: "zero\n" }, selection: { anchor: 0 } });
    expect(shown()).toBe("Uncommitted change");
    v.dispatch({ selection: { anchor: 6 } });
    expect(shown()).toBe("Ann, 3 days ago · Fix the thing");
    v.dispatch({ effects: setBlame.of(null) });
    expect(shown()).toBeNull();
  });

  it("a blame read for older text is moved onto the editor's text", () => {
    const v = make("one\nnew\ntwo");
    v.dispatch({
      selection: { anchor: v.state.doc.line(3).from },
      effects: setBlame.of({
        commits: [commit(), commit({ author: "Bo" })],
        lines: [0, 1],
        text: "one\ntwo",
      }),
    });
    expect(shown()).toMatch(/^Bo,/);
  });
});

describe("the blame opens its commit (T-INV-35, WA-08)", () => {
  let view: EditorView | null = null;
  afterEach(() => view?.destroy());

  const make = (open?: (hash: string) => void) => {
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: "one\ntwo", extensions: inlineBlame(() => NOW, open) }),
    });
    view.dispatch({
      effects: setBlame.of({
        commits: [commit(), commit({ uncommitted: true, hash: "" })],
        lines: [0, 1],
        text: "one\ntwo",
      }),
    });
    return view;
  };
  const blame = () => view!.dom.querySelector<HTMLElement>(".cm-inline-blame")!;
  const ctrlAltB = (v: EditorView) =>
    v.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        code: "KeyB",
        keyCode: 66,
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

  it("a click on a committed line's blame, or Ctrl+Alt+B, opens the commit", () => {
    const opened: string[] = [];
    const v = make((hash) => opened.push(hash));
    expect(blame()).toHaveClass("cm-inline-blame--link");
    expect(blame().title).toContain("Click to open the commit");
    blame().click();
    expect(opened).toEqual(["abcdef12"]);
    ctrlAltB(v);
    expect(opened).toEqual(["abcdef12", "abcdef12"]);
    // An uncommitted line has no commit: not a link, and the key does nothing.
    v.dispatch({ selection: { anchor: 5 } });
    expect(blame()).toHaveTextContent("Uncommitted change");
    expect(blame()).not.toHaveClass("cm-inline-blame--link");
    blame().click();
    ctrlAltB(v);
    expect(opened).toHaveLength(2);
  });

  it("without an opener the blame is text only", () => {
    make();
    expect(blame()).not.toHaveClass("cm-inline-blame--link");
    expect(blame().title).not.toContain("Click");
  });
});
