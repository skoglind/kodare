// The comparison of a document with the disk (T-INV-65, DOC-17).
import { describe, expect, it } from "vitest";
import { comparison, MAX_EDIT_LENGTH } from "./compare";
import { diffRows } from "./DiffView";

describe("comparison", () => {
  it("the same text is no difference", () => {
    expect(comparison("a\nb\n", "a\nb\n")).toEqual({ kind: "same" });
    // CRLF against LF compares the text only.
    expect(comparison("a\r\nb\r\n", "a\nb\n")).toEqual({ kind: "same" });
  });

  it("is a unified diff of the disk (-) against the tab (+), with context", () => {
    const disk = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n";
    const mine = "one\ntwo\nthree\nFOUR\nfive\nsix\nseven\neight\nnine\n";
    const result = comparison(disk, mine);
    expect(result).toEqual({
      kind: "diff",
      lines: [
        "@@ -1,8 +1,9 @@",
        " one",
        " two",
        " three",
        "-four",
        "+FOUR",
        " five",
        " six",
        " seven",
        " eight",
        "+nine",
      ],
    });
    // DiffLines reads it: the line numbers of each side.
    const rows = diffRows(result.kind === "diff" ? result.lines : []);
    expect(rows[4]).toMatchObject({ old: 4, new: null, target: 4 });
    expect(rows[5]).toMatchObject({ old: null, new: 4, target: 4 });
    expect(rows[10]).toMatchObject({ old: null, new: 9 });
  });

  it("an empty side starts before its first line, as Git writes it", () => {
    expect(comparison("", "x\n")).toEqual({ kind: "diff", lines: ["@@ -0,0 +1,1 @@", "+x"] });
    expect(comparison("x\n", "")).toEqual({ kind: "diff", lines: ["@@ -1,1 +0,0 @@", "-x"] });
  });

  it("CRLF lines show without their \\r", () => {
    const result = comparison("a\r\nb\r\n", "a\r\nc\r\n");
    expect(result).toEqual({ kind: "diff", lines: ["@@ -1,2 +1,2 @@", " a", "-b", "+c"] });
  });

  it("gives up past the edit length it allows", () => {
    const many = (prefix: string) =>
      Array.from({ length: MAX_EDIT_LENGTH }, (_, i) => `${prefix}${i}`).join("\n");
    expect(comparison(many("a"), many("b"))).toEqual({ kind: "tooLarge" });
  });
});
