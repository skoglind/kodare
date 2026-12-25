import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { mapLines } from "./blame";

describe("mapLines", () => {
  it.each([
    ["an edited line", "a\nb\nc", { from: 2, to: 3, insert: "B" }, [0, -1, 2]],
    ["a new line", "a\nb\nc", { from: 2, insert: "new\n" }, [0, -1, 1, 2]],
    ["a deleted line", "a\nb\nc", { from: 2, to: 4 }, [0, 2]],
    ["a line split in two", "ab\nc", { from: 1, insert: "\n" }, [-1, -1, 1]],
    ["two lines joined", "a\nb\nc", { from: 1, to: 2 }, [-1, 2]],
    [
      "two edits at once",
      "a\nb\nc\nd",
      [
        { from: 0, insert: "x" },
        { from: 6, insert: "y" },
      ],
      [-1, 1, 2, -1],
    ],
  ])("%s: only what was touched loses its blame", (_, before, changes, want) => {
    const state = EditorState.create({ doc: before });
    const tr = state.update({ changes });
    const lines = before.split("\n").map((_line, i) => i);
    expect(mapLines(lines, state.doc, tr.newDoc, tr.changes)).toEqual(want);
  });
});
