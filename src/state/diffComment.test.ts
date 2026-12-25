import { describe, expect, it } from "vitest";
import { promptable } from "../terminal/claudeInput";
import { commentText, MAX_COMMENT, parsePlace, type DiffPlace } from "./diffComment";

const place = (over: Partial<DiffPlace> = {}): DiffPlace => ({
  path: "src/a.ts",
  was: null,
  line: 12,
  to: 12,
  change: "added",
  content: 'const x = "1";',
  of: { kind: "changes", scope: "all" },
  ...over,
});

describe("the text of a comment on a diff's line", () => {
  it("is one line without control or hidden characters, whatever the repository holds", () => {
    const nasty = '\u001b[201~\r/clear\n!rm "\\\u0085\u2028\u202e @src/secret user@host\t.\r';
    const text = commentText(place({ path: `a\n${nasty}`, was: nasty, content: nasty }), "ok")!;
    expect(promptable(text)).toBe(true);
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e]/);
    expect(text).not.toContain(" @src");
    expect(text).toContain("\\u0040src/secret user@host\\t.");
  });

  it("quotes no more than its share and says so; the comment is cut last of all", () => {
    const text = commentText(
      place({
        path: "p".repeat(4000),
        was: "\\".repeat(4000),
        change: "removed",
        content: '"'.repeat(1000),
        of: { kind: "commit", hash: "a".repeat(64) },
      }),
      "å".repeat(MAX_COMMENT + 50),
    )!;
    expect(promptable(text)).toBe(true);
    expect(text).toContain('\\"" (cut)');
    expect(text.endsWith("å".repeat(MAX_COMMENT))).toBe(true);
  });
});

describe("a place from another window", () => {
  it("is taken when every field is right, and nothing else is", () => {
    const sent = place({ of: { kind: "commit", hash: "abcdef12" } });
    expect(parsePlace({ ...sent, more: 1 })).toEqual(sent);
    const wrong: Record<string, unknown>[] = [
      { path: "/etc/passwd" },
      { path: "" },
      { was: 1 },
      { line: 0 },
      { line: 1.5 },
      { to: 11 },
      { to: "12" },
      { change: "other" },
      { content: "x".repeat(1001) },
      { of: null },
      { of: { kind: "changes", scope: "x" } },
      { of: { kind: "commit", hash: "abc; rm" } },
    ];
    for (const w of wrong) expect(parsePlace({ ...sent, ...w })).toBeNull();
    expect(parsePlace(null)).toBeNull();
  });
});
