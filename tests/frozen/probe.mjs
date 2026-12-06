// Run with `node --import ./tests/frozen/register.mjs tests/frozen/probe.mjs` (tests/frozenPrototypeRuntime.test.ts):
// freezes Object.prototype like Tauri's `freezePrototype`, loads Mermaid with every lazily imported chunk and parses
// one diagram of each type. Prints JSON: the failures caused by the frozen prototype.
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// A file URL for import(): Windows' absolute paths are no module specifiers ("d:" reads as a scheme).
const url = (...parts) => pathToFileURL(join(...parts)).href;
const { DIAGRAMS } = await import(url(root, "tests/frozen/diagrams.ts"));
const { JSDOM } = await import(url(root, "node_modules/jsdom/lib/api.js"));
// DOMPurify (inside Mermaid) needs a window when it loads; jsdom is created before the freeze.
const dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;

Object.freeze(Object.prototype); // exactly what Tauri injects

const frozen = (e) => /read.only|readonly/i.test(String(e));
const where = (e) =>
  (e?.stack ?? "")
    .split("\n")
    .find((l) => l.includes("node_modules"))
    ?.trim() ?? "";
const failures = [];
const chunks = join(root, "node_modules/mermaid/dist/chunks/mermaid.core");
const modules = [
  join(root, "node_modules/mermaid/dist/mermaid.core.mjs"),
  join(root, "node_modules/lodash-es/lodash.js"),
  ...readdirSync(chunks)
    .filter((f) => f.endsWith(".mjs"))
    .map((f) => join(chunks, f)),
];
for (const m of modules) {
  try {
    await import(url(m));
  } catch (e) {
    if (frozen(e))
      failures.push({ step: `import ${m.slice(root.length + 1)}`, error: String(e), at: where(e) });
  }
}
const { default: mermaid } = await import(url(modules[0]));
mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
const parsed = [];
for (const [name, source] of Object.entries(DIAGRAMS)) {
  try {
    await mermaid.parse(source);
    parsed.push(name);
  } catch (e) {
    failures.push({ step: `parse ${name}`, error: String(e), at: where(e) });
  }
}
// lodash's wrapper still chains after the rewrites.
const { default: _ } = await import(url(root, "node_modules/lodash-es/lodash.js"));
if (
  _.chain([1, 2])
    .map((x) => x * 2)
    .value()
    .join() !== "2,4"
)
  failures.push({ step: "lodash chain", error: "", at: "" });
console.log(JSON.stringify({ modules: modules.length, parsed, failures }));
