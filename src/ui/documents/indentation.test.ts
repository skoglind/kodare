// T-INV-61 (DOC-02): the indentation Tab and Enter use, found in the file or the language's usual one.
import { EditorState } from "@codemirror/state";
import { getIndentUnit } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import {
  defaultIndentation,
  detectIndentation,
  indentationExtensions,
  indentationLabel,
} from "./indentation";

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

  it("falls back to the language's usual indentation with too few indented lines", () => {
    expect(detectIndentation("x = 1\n", "a.py", "python")).toEqual({
      kind: "spaces",
      width: 4,
      detected: false,
    });
    expect(detectIndentation("", "a.ts", "typescript")).toMatchObject({ width: 2 });
    expect(detectIndentation("", "main.go", "go")).toMatchObject({ kind: "tabs" });
    expect(detectIndentation("", "notes.txt", null)).toMatchObject({ kind: "spaces", width: 4 });
  });

  it("only looks at the start of a large file", () => {
    // 90 KB indented with tabs, then twice as many lines indented with spaces.
    const start = lines("a {", "\tb", "}").repeat(10_000);
    const rest = lines("x {", "  y", "}").repeat(20_000);
    expect(detectIndentation(start + rest, "big.c", "c")).toMatchObject({ kind: "tabs" });
    expect(detectIndentation(rest + start, "big.c", "c")).toMatchObject({ kind: "spaces" });
  });
});

describe("defaultIndentation", () => {
  it("Makefiles use tabs", () => {
    expect(defaultIndentation("Makefile", null)).toMatchObject({ kind: "tabs" });
    expect(defaultIndentation("rules.mk", null)).toMatchObject({ kind: "tabs" });
    expect(defaultIndentation("src/GNUmakefile", null)).toMatchObject({ kind: "tabs" });
  });
});

describe("indentationExtensions and the label", () => {
  it("sets CodeMirror's indent unit and tab size", () => {
    const tabState = EditorState.create({
      extensions: indentationExtensions({ kind: "tabs", width: 8, detected: true }, 4),
    });
    expect(tabState.facet(EditorState.tabSize)).toBe(8);
    expect(getIndentUnit(tabState)).toBe(8);
    const spaceState = EditorState.create({
      extensions: indentationExtensions({ kind: "spaces", width: 2, detected: true }, 3),
    });
    expect(getIndentUnit(spaceState)).toBe(2);
    expect(spaceState.facet(EditorState.tabSize)).toBe(3);
  });

  it("names the kind and width", () => {
    expect(indentationLabel({ kind: "spaces", width: 2, detected: true })).toBe("Spaces: 2");
    expect(indentationLabel({ kind: "tabs", width: 4, detected: false })).toBe("Tabs: 4");
  });
});
