// Run with `node --import ./tests/frozen/register.mjs tests/frozen/grammars.mjs` (tests/frozenPrototypeRuntime.test.ts):
// freezes Object.prototype like Tauri's `freezePrototype`, loads every editor grammar (src/ui/documents/grammars.ts,
// the lazily imported stream modes included; T-INV-62) and parses a sample with each. Prints JSON: the grammars that
// parsed and the failures caused by the frozen prototype.
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// A file URL for import(): Windows' absolute paths are no module specifiers ("d:" reads as a scheme).
const url = (...parts) => pathToFileURL(join(...parts)).href;

Object.freeze(Object.prototype); // exactly what Tauri injects

const { GRAMMAR_KEYS, loadGrammar } = await import(url(root, "src/ui/documents/grammars.ts"));
// Something of every family: C-like, markup, CSS, shell, diff, INI; with names that are Object.prototype's own.
const SAMPLE = [
  "package main // constructor toString",
  'class A { constructor() { this.valueOf = 1; } } int main(void) { return "x"; }',
  '<?xml version="1.0"?><a b="c">text</a> a { color: red; } $v: 1px;',
  '#!/bin/sh\necho "$HOME" # c',
  "--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y",
  "[section]\nkey = value",
  "FROM alpine\nRUN echo a",
].join("\n");

const frozen = (e) => /read.only|readonly/i.test(String(e));
const where = (e) =>
  (e?.stack ?? "")
    .split("\n")
    .find((l) => l.includes("node_modules"))
    ?.trim() ?? "";
const failures = [];
const parsed = [];
for (const key of GRAMMAR_KEYS) {
  try {
    const grammar = await loadGrammar(key);
    grammar.language.parser.parse(SAMPLE);
    parsed.push(key);
  } catch (e) {
    failures.push({ step: key, error: String(e), at: where(e), frozen: frozen(e) });
  }
}
console.log(JSON.stringify({ keys: GRAMMAR_KEYS, parsed, failures }));
