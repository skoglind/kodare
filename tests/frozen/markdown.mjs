// `node --import ./tests/frozen/register.mjs tests/frozen/markdown.mjs`: freezes Object.prototype
// like Tauri's `freezePrototype` and runs a sample through the Markdown modules and their plug-ins.
// Prints JSON: the steps that ran and the failures.
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// import() reads Windows' "d:" as a scheme.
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
await step("load extensions", async () => {
  const ext = await import(url(root, "src/ui/documents/markdown/extensions.ts"));
  const { default: MarkdownIt } = await import("markdown-it");
  const md = new MarkdownIt();
  ext.frontMatter(md);
  ext.footnotes(md, "read", true);
  ext.alerts(md);
  const html = md.render(SAMPLE);
  if (!html.includes("footnote") || !html.includes("md-alert"))
    throw new Error("no footnote or alert");
});
console.log(JSON.stringify({ done, failures }));
