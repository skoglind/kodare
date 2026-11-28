// T-CHG-10 (D-087): every Markdown file in the repository (the AI workspace when it is there, the READMEs, the
// bundled templates, …) survives the editable preview's parse and serialize unchanged, byte for byte.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSource, serializeDoc } from "../src/ui/documents/markdown/wysiwyg/model";
import { touchEveryBlock } from "../src/ui/documents/markdown/wysiwyg/touch.testkit";

const SKIP = new Set(["node_modules", "dist", "gen"]);
const files: string[] = [];
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith(".") || name.startsWith("target")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith(".md")) files.push(p);
  }
};
walk(resolve(import.meta.dirname, ".."));

describe("round trip over the repository's Markdown", () => {
  it(`${files.length} files are byte-identical after a round trip`, () => {
    // The public tree has no AI workspace, but its READMEs and templates.
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const parsed = parseSource(src);
      expect(serializeDoc(parsed.doc, parsed), f).toBe(src);
    }
  });

  // F-M13-Q-01: an unedited round trip takes every block as written; this edits each block once.
  it("editing any block changes that block's source only", () => {
    const problems = files.flatMap((f) =>
      touchEveryBlock(readFileSync(f, "utf8")).map((p) => `${f}: ${p}`),
    );
    expect(problems).toEqual([]);
  }, 30_000);
});
