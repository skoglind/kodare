import { describe, expect, it } from "vitest";
import { titleOf } from "./documents";
import { exactPath, isWithin, movedPath, shownBaseName, shownPath } from "./wirePath";

describe("wire paths as text (F-M3-Q-02)", () => {
  const bidi = "x‮gnp.sh";
  it("exact text decodes non-UTF-8 components; shown text also masks invisible characters", () => {
    expect(exactPath("\u00006869/a.txt")).toBe("hi/a.txt");
    expect(exactPath(`d/${bidi}`)).toBe(`d/${bidi}`);
    expect(shownPath(`d/${bidi}`)).toBe("d/x�gnp.sh");
    expect(shownBaseName("a/\u00006869")).toBe("hi");
  });

  it("tab titles are shown text (no bidi override passes for a .png)", () => {
    expect(titleOf(`d/${bidi}`)).toBe("x�gnp.sh");
  });

  it("moves and containment", () => {
    expect(isWithin("a/b", "a")).toBe(true);
    expect(isWithin("ab", "a")).toBe(false);
    expect(movedPath("a/b/c", "a/b", "x")).toBe("x/c");
    expect(movedPath("a/bc", "a/b", "x")).toBe("a/bc");
  });
});
