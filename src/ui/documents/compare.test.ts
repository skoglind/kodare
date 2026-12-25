import { describe, expect, it } from "vitest";
import { comparison, MAX_EDIT_LENGTH } from "./compare";
import { diffRows } from "./DiffView";

describe("comparison", () => {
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
    const rows = diffRows(result.kind === "diff" ? result.lines : []);
    expect(rows[4]).toMatchObject({ old: 4, new: null, target: 4 });
    expect(rows[5]).toMatchObject({ old: null, new: 4, target: 4 });
    expect(rows[10]).toMatchObject({ old: null, new: 9 });
  });

  it("gives up past the edit length it allows", () => {
    const many = (prefix: string) =>
      Array.from({ length: MAX_EDIT_LENGTH }, (_, i) => `${prefix}${i}`).join("\n");
    expect(comparison(many("a"), many("b"))).toEqual({ kind: "tooLarge" });
  });
});
