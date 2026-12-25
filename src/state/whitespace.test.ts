import { describe, expect, it } from "vitest";
import type { EditorConfig } from "../ipc/types";
import { applyEditorConfig, whitespaceRules } from "./whitespace";

const ec = (c: Partial<EditorConfig>): EditorConfig => ({ files: [".editorconfig"], ...c });

describe("whitespace hygiene by .editorconfig", () => {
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
    // A Markdown hard break too: the project decides per *.md.
    expect(applyEditorConfig("line one  \nline two\n", trim)).toBe("line one\nline two\n");
    // A no-break space is not whitespace Kodare removes.
    expect(applyEditorConfig("a \n", trim)).toBe("a \n");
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
});
