import { describe, expect, it } from "vitest";
import { exactPath, shownBaseName, shownPath } from "./wirePath";

describe("wire paths as text", () => {
  const bidi = "x‮gnp.sh";
  it("exact text decodes non-UTF-8 components; shown text also masks invisible characters", () => {
    expect(exactPath("\u00006869/a.txt")).toBe("hi/a.txt");
    expect(exactPath(`d/${bidi}`)).toBe(`d/${bidi}`);
    expect(shownPath(`d/${bidi}`)).toBe("d/x�gnp.sh");
    expect(shownBaseName("a/\u00006869")).toBe("hi");
  });

  it("a name shown alone passes for no other (no bidi override makes a .png)", () => {
    expect(shownBaseName(`d/${bidi}`)).toBe("x�gnp.sh");
  });
});
