// Mermaid and the editor's grammars under a frozen Object.prototype, in a Node child process
// (tests/frozen/).
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { DIAGRAMS } from "./frozen/diagrams";
import { root } from "./helpers/repo";

describe("Mermaid under a frozen Object.prototype", () => {
  it("draws every diagram type, without rewrites", () => {
    const out = execFileSync(process.execPath, ["tests/frozen/probe.mjs"], {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const result = JSON.parse(out.trim().split("\n").at(-1)!) as {
      drawn: string[];
      failures: { step: string; error: string }[];
    };
    expect(result.failures).toEqual([]);
    expect(result.drawn).toEqual(Object.keys(DIAGRAMS));
  }, 90_000);
});

describe("Editor grammars under a frozen Object.prototype", () => {
  it("loads every grammar, the lazily imported ones included, and parses with each", () => {
    const out = execFileSync(
      process.execPath,
      ["--import", "./tests/frozen/register.mjs", "tests/frozen/grammars.mjs"],
      { cwd: root, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
    );
    const result = JSON.parse(out.trim().split("\n").at(-1)!) as {
      keys: string[];
      parsed: string[];
      failures: { step: string; error: string; frozen: boolean }[];
    };
    expect(result.failures).toEqual([]);
    expect(result.parsed).toEqual(result.keys);
    expect(result.keys.length).toBeGreaterThan(30);
  }, 90_000);
});

describe("Markdown plug-ins under a frozen Object.prototype", () => {
  it("markdown-it-footnote loads and the Markdown extensions render", () => {
    const out = execFileSync(
      process.execPath,
      ["--import", "./tests/frozen/register.mjs", "tests/frozen/markdown.mjs"],
      { cwd: root, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
    );
    const result = JSON.parse(out.trim().split("\n").at(-1)!) as {
      done: string[];
      failures: { step: string; error: string }[];
    };
    expect(result.failures).toEqual([]);
    expect(result.done).toEqual(["load extensions"]);
  }, 90_000);
});
