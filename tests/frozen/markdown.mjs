// Run with `node --import ./tests/frozen/register.mjs tests/frozen/markdown.mjs` (tests/frozenPrototypeRuntime.test.ts):
// freezes Object.prototype like Tauri's `freezePrototype`, loads the Markdown modules with their plug-ins
// (markdown-it-footnote, prosemirror-inputrules; T-INV-66) and parses, edits and writes a sample. Prints JSON: the
// steps that ran and the failures.
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// A file URL for import(): Windows' absolute paths are no module specifiers ("d:" reads as a scheme).
const url = (...parts) => pathToFileURL(join(...parts)).href;

Object.freeze(Object.prototype); // exactly what Tauri injects

const failures = [];
const done = [];
const step = async (name, fn) => {
  try {
    await fn();
    done.push(name);
  } catch (e) {
    failures.push({ step: name, error: String(e) });
  }
};
// Labels that are Object.prototype's own names.
const SAMPLE = [
  "---",
  "constructor: x",
  "---",
  "",
  "# Title <kbd>toString</kbd>",
  "",
  "Text[^constructor] and[^toString].",
  "",
  "> [!NOTE]",
  "> valueOf",
  "",
  "| a | b |",
  "|:-|-:|",
  "| 1 | 2 |",
  "",
  "[^constructor]: One.",
  "[^toString]: Two.",
  "",
].join("\n");
let model;
await step("load model", async () => {
  model = await import(url(root, "src/ui/documents/markdown/wysiwyg/model.ts"));
});
await step("load structure", async () => {
  const { structureRules } = await import(
    url(root, "src/ui/documents/markdown/wysiwyg/structure.ts")
  );
  if (!structureRules) throw new Error("no input rules");
});
await step("round trip", () => {
  const parsed = model.parseSource(SAMPLE);
  if (model.serializeDoc(parsed.doc, parsed) !== SAMPLE) throw new Error("changed");
});
await step("edit a table", async () => {
  const { touchEveryBlock } = await import(
    url(root, "src/ui/documents/markdown/wysiwyg/touch.testkit.ts")
  );
  const problems = touchEveryBlock(SAMPLE);
  if (problems.length > 0) throw new Error(problems.join("; "));
});
console.log(JSON.stringify({ done, failures }));
