import { describe, expect, it } from "vitest";
import { detectIndentation } from "./indentation";

const lines = (...l: string[]) => l.join("\n") + "\n";

describe("detectIndentation", () => {
  it("finds 2 spaces even where the code goes 4 and 6 deep", () => {
    const text = lines(
      "function a() {",
      "  if (x) {",
      "    for (;;) {",
      "      y();",
      "    }",
      "  }",
      "}",
    );
    expect(detectIndentation(text, "a.ts", "typescript")).toEqual({
      kind: "spaces",
      width: 2,
      detected: true,
    });
  });

  it("finds 4 spaces in a 2-space language, skipping block comment continuations", () => {
    const text = lines(
      "/**",
      " * Docs.",
      " */",
      "function a() {",
      "    if (x) {",
      "        y();",
      "    }",
      "}",
    );
    expect(detectIndentation(text, "a.js", "javascript")).toMatchObject({
      kind: "spaces",
      width: 4,
    });
  });

  it("finds tabs (CRLF lines too), shown at the tab width", () => {
    const text = "func a() {\r\n\tif x {\r\n\t\ty()\r\n\t}\r\n}\r\n";
    expect(detectIndentation(text, "a.go", "go", 8)).toEqual({
      kind: "tabs",
      width: 8,
      detected: true,
    });
  });
});
