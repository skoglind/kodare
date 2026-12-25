import { describe, expect, it } from "vitest";
import { lineOf, lineText, startOfLine } from "./lines";

describe("lines as every view counts them", () => {
  const text = "a\r\nbb\rccc\ndd";
  it("breaks at CRLF, a lone CR and LF (CodeMirror's rule)", () => {
    expect([0, 1, 3, 4, 6, 7, 10, 11].map((p) => lineOf(text, p))).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3,
    ]);
    expect([0, 1, 2, 3, 9].map((l) => startOfLine(text, l))).toEqual([0, 3, 6, 10, text.length]);
    expect([0, 1, 2, 3].map((l) => lineText(text, l))).toEqual(["a", "bb", "ccc", "dd"]);
  });
});
