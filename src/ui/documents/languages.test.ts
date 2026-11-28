// T-M3-08 — language choice, line separators, go-to positions (AC-M3-23, REQ-DOC-17, F-T-M3-07-15).
import { describe, expect, it } from "vitest";
import { languageOf, lineSeparatorOf, positionOf } from "./languages";

describe("languageOf (AC-M3-23)", () => {
  it.each([
    ["package.json", "json"],
    ["a.yml", "yaml"],
    ["Cargo.toml", "toml"],
    ["schema.sql", "sql"],
    ["a.js", "javascript"],
    ["a.ts", "typescript"],
    ["App.tsx", "tsx"],
    ["main.rs", "rust"],
    ["x.py", "python"],
    ["README.md", "markdown"],
    ["run.sh", "shell"],
    [".bashrc", "shell"],
  ] as const)("%s → %s", (name, lang) => expect(languageOf(name)).toBe(lang));

  it("covers more config names, JSON with comments and scripts by their #! line (F-T-M3-08-07)", () => {
    expect(languageOf(".zprofile")).toBe("shell");
    expect(languageOf("Pipfile")).toBe("toml");
    expect(languageOf("tsconfig.json")).toBe("jsonc");
    expect(languageOf("a.json5")).toBe("jsonc");
    expect(languageOf("deploy", "#!/usr/bin/env bash\necho")).toBe("shell");
    expect(languageOf("tool", "#!/usr/bin/python3\n")).toBe("python");
    expect(languageOf("notes", "no shebang")).toBeNull();
  });

  it("other text is plain", () => {
    expect(languageOf("notes.txt")).toBeNull();
    expect(languageOf("Makefile")).toBeNull();
    expect(languageOf(".env")).toBeNull();
    expect(languageOf("constructor")).toBeNull();
  });
});

describe("lineSeparatorOf (F-T-M3-07-15)", () => {
  it("keeps CRLF files CRLF", () => {
    expect(lineSeparatorOf("a\r\nb\r\n")).toBe("\r\n");
    expect(lineSeparatorOf("a\nb")).toBe("\n");
    expect(lineSeparatorOf("no line break")).toBe("\n");
    expect(lineSeparatorOf("\nfirst empty")).toBe("\n");
  });
});

describe("positionOf (REQ-DOC-17)", () => {
  // "ab\nå😀 x\n" → line 1 from 0 (length 2), line 2 from 3 (length 5 in UTF-16: å=1, 😀=2, space, x)
  const lines = [
    { from: 0, length: 2 },
    { from: 3, length: 5 },
  ];
  const at = (n: number) => lines[n - 1] ?? null;
  it("maps a line and a UTF-16 range to positions, clamped", () => {
    expect(positionOf(at, 2, 2, [3, 4])).toEqual({ anchor: 6, head: 7 });
    expect(positionOf(at, 2, 2)).toEqual({ anchor: 3, head: 3 });
    expect(positionOf(at, 2, 9, [0, 99])).toEqual({ anchor: 3, head: 8 });
    expect(positionOf(at, 2, 0)).toEqual({ anchor: 0, head: 0 });
  });
});
