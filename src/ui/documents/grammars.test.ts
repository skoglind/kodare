// T-INV-62 (DOC-03): every language key has a grammar that highlights a sample; the bundled ones are there at once,
// the others are loaded on first use and kept.
import { LanguageSupport } from "@codemirror/language";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import { describe, expect, it } from "vitest";
import { grammarArriving, grammarNow, loadGrammar } from "./grammars";
import type { LanguageKey } from "./languages";

/** A line of each language with at least one highlighted token. */
const SAMPLES: Record<LanguageKey, string> = {
  json: '{"a": 1}',
  jsonc: '// c\n{"a": 1}',
  yaml: "a: 1 # c",
  toml: 'a = "b"',
  sql: "SELECT 1;",
  javascript: "const a = 1;",
  jsx: "const a = <b />;",
  typescript: "let a: number = 1;",
  tsx: "const a = <b />;",
  rust: "fn main() {}",
  python: "def f(): pass",
  markdown: "# Title",
  shell: 'echo "a"',
  html: '<p class="a">b</p>',
  css: "a { color: red; }",
  scss: "$a: 1px; .b { width: $a; }",
  less: "@a: 1px; .b { width: @a; }",
  sass: "$a: 1px\n.b\n  width: $a",
  xml: '<?xml version="1.0"?><a b="c"/>',
  go: "package main\nfunc main() {}",
  c: "int main(void) { return 0; }",
  cpp: "class A { public: int b; };",
  java: "public class A {}",
  csharp: "public class A {}",
  kotlin: "fun main() {}",
  scala: "object A { val b = 1 }",
  dart: "void main() {}",
  ruby: "def a; end",
  dockerfile: "FROM alpine\nRUN echo a",
  diff: "--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y",
  properties: "[section]\nkey = value",
  lua: "local a = 1",
  swift: "let a = 1",
  powershell: "$a = 1",
  perl: "my $a = 1;",
  protobuf: 'syntax = "proto3";',
  cmake: "project(a)",
  nginx: "server { listen 80; }",
  groovy: "def a = 1",
  r: "a <- function(x) x",
};

const BUNDLED: LanguageKey[] = [
  "json",
  "jsonc",
  "yaml",
  "toml",
  "sql",
  "javascript",
  "jsx",
  "typescript",
  "tsx",
  "rust",
  "python",
  "markdown",
  "shell",
  "html",
  "css",
];

function classesOf(grammar: LanguageSupport, code: string): string[] {
  const classes: string[] = [];
  highlightCode(
    code,
    grammar.language.parser.parse(code),
    classHighlighter,
    (_text, cls) => cls && classes.push(cls),
    () => undefined,
  );
  return classes;
}

describe("grammars (T-INV-62)", () => {
  it("bundled grammars are at hand at once; the others start loading and arrive later", () => {
    for (const key of BUNDLED) expect(grammarNow(key), key).toBeInstanceOf(LanguageSupport);
    expect(grammarNow("go")).toBeUndefined();
    expect(grammarArriving("go")).toBeInstanceOf(Promise);
  });

  it.each(Object.keys(SAMPLES) as LanguageKey[])("%s highlights a sample", async (key) => {
    const grammar = await loadGrammar(key);
    expect(classesOf(grammar, SAMPLES[key]).length).toBeGreaterThan(0);
    // Kept: the same instance every time (a new one would reset the editor's parse tree).
    expect(grammarNow(key)).toBe(grammar);
    expect(await loadGrammar(key)).toBe(grammar);
    expect(grammarArriving(key)).toBeUndefined();
  });
});
