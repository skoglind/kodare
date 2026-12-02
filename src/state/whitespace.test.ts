import { describe, expect, it } from "vitest";
import type { EditorConfig } from "../ipc/types";
import { applyEditorConfig, charsetNote, describeRules, whitespaceRules } from "./whitespace";

const ec = (c: Partial<EditorConfig>): EditorConfig => ({ files: [".editorconfig"], ...c });

describe("whitespace hygiene by .editorconfig (T-INV-77)", () => {
  it("changes nothing without rules that change text", () => {
    const text = "a  \r\nb\t\n";
    expect(applyEditorConfig(text, null)).toBe(text);
    expect(applyEditorConfig(text, ec({}))).toBe(text);
    expect(
      applyEditorConfig(text, ec({ indentStyle: "tab", indentSize: 4, charset: "latin1" })),
    ).toBe(text);
    expect(applyEditorConfig(text, ec({ trimTrailingWhitespace: false }))).toBe(text);
    expect(whitespaceRules(ec({ trimTrailingWhitespace: false, indentSize: 2 }))).toBeNull();
  });

  it("trims spaces and tabs before every line break and at the end, keeping each break", () => {
    const trim = ec({ trimTrailingWhitespace: true });
    expect(applyEditorConfig("a  \r\nb\t\rc \nd \t", trim)).toBe("a\r\nb\rc\nd");
    expect(applyEditorConfig("  lead stays\n", trim)).toBe("  lead stays\n");
    // A no-break space is not whitespace Kodare removes.
    expect(applyEditorConfig("a \n", trim)).toBe("a \n");
  });

  it("trims a Markdown hard break too when the file asks (the project decides per *.md)", () => {
    expect(applyEditorConfig("line one  \nline two\n", ec({ trimTrailingWhitespace: true }))).toBe(
      "line one\nline two\n",
    );
  });

  it("converts every line break to end_of_line", () => {
    expect(applyEditorConfig("a\r\nb\rc\nd", ec({ endOfLine: "lf" }))).toBe("a\nb\nc\nd");
    expect(applyEditorConfig("a\nb\n", ec({ endOfLine: "crlf" }))).toBe("a\r\nb\r\n");
    expect(applyEditorConfig("a\nb\n", ec({ endOfLine: "cr" }))).toBe("a\rb\r");
  });

  it("adds a final line break with the file's own break, or end_of_line's", () => {
    const final = ec({ insertFinalNewline: true });
    expect(applyEditorConfig("a\r\nb", final)).toBe("a\r\nb\r\n");
    expect(applyEditorConfig("a\nb\n", final)).toBe("a\nb\n");
    expect(applyEditorConfig("single", final)).toBe("single\n");
    expect(applyEditorConfig("a\nb", ec({ insertFinalNewline: true, endOfLine: "crlf" }))).toBe(
      "a\r\nb\r\n",
    );
    expect(applyEditorConfig("", final)).toBe("");
  });

  it("removes the final line breaks when insert_final_newline is false", () => {
    const none = ec({ insertFinalNewline: false });
    expect(applyEditorConfig("a\nb\n", none)).toBe("a\nb");
    expect(applyEditorConfig("a\n\n\n", none)).toBe("a");
    expect(applyEditorConfig("a", none)).toBe("a");
  });

  it("applies all three together", () => {
    const all = ec({ trimTrailingWhitespace: true, insertFinalNewline: true, endOfLine: "lf" });
    expect(applyEditorConfig("a \r\nb\t", all)).toBe("a\nb\n");
    expect(applyEditorConfig("x\n   ", all)).toBe("x\n");
  });

  it("describes the rules for the Format button", () => {
    expect(
      describeRules(
        whitespaceRules(
          ec({ trimTrailingWhitespace: true, endOfLine: "crlf", insertFinalNewline: true }),
        )!,
      ),
    ).toBe("trims trailing whitespace, uses CRLF line breaks, ends the file with a line break");
  });

  it("checks charset without converting anything", () => {
    expect(charsetNote(null, "x")).toBeNull();
    expect(charsetNote(ec({ charset: "utf-8" }), "x")).toBeNull();
    expect(charsetNote(ec({ charset: "utf-8" }), "\uFEFFx")).toMatch(/without a byte-order mark/);
    expect(charsetNote(ec({ charset: "utf-8-bom" }), "\uFEFFx")).toBeNull();
    expect(charsetNote(ec({ charset: "utf-8-bom" }), "x")).toMatch(/does not add one/);
    expect(charsetNote(ec({ charset: "latin1" }), "x")).toBe(
      ".editorconfig asks for latin1; Kodare saves UTF-8 only.",
    );
  });
});
