// F-T-M3-09-02: Mermaid and every diagram type must load under Tauri's `freezePrototype`. A Node child process
// freezes Object.prototype, applies build/frozenPrototypeFix.ts's rewrites through module hooks (tests/frozen/) and
// loads Mermaid's chunks and parses one diagram of each type. Drawing them is checked in the app (e2e m3).
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DIAGRAMS } from "./frozen/diagrams";

const root = join(import.meta.dirname, "..");

describe("Mermaid under a frozen Object.prototype", () => {
  it("loads every chunk and parses every diagram type with the build's rewrites", () => {
    const out = execFileSync(
      process.execPath,
      ["--import", "./tests/frozen/register.mjs", "tests/frozen/probe.mjs"],
      { cwd: root, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
    );
    const result = JSON.parse(out.trim().split("\n").at(-1)!) as {
      modules: number;
      parsed: string[];
      failures: { step: string; error: string; at: string }[];
    };
    expect(result.failures).toEqual([]);
    expect(result.modules).toBeGreaterThan(50);
    expect(result.parsed).toEqual(Object.keys(DIAGRAMS));
  }, 90_000);

  it("the check itself notices a missing rewrite", () => {
    // Without the module hooks the dependencies throw on load: a reported failure or a crash of the probe.
    let output: string;
    try {
      output = execFileSync(process.execPath, ["tests/frozen/probe.mjs"], {
        cwd: root,
        encoding: "utf8",
        timeout: 60_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      output = String((e as { stderr?: string }).stderr);
    }
    expect(output).toMatch(/read.only/i);
  }, 90_000);
});

describe("Editor grammars under a frozen Object.prototype (T-INV-62)", () => {
  const probe = (hooks: boolean) => {
    const out = execFileSync(
      process.execPath,
      [...(hooks ? ["--import", "./tests/frozen/register.mjs"] : []), "tests/frozen/grammars.mjs"],
      { cwd: root, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
    );
    return JSON.parse(out.trim().split("\n").at(-1)!) as {
      keys: string[];
      parsed: string[];
      failures: { step: string; error: string; frozen: boolean }[];
    };
  };

  it("loads every grammar, the lazily imported ones included, and parses with each", () => {
    const result = probe(true);
    expect(result.failures).toEqual([]);
    expect(result.parsed).toEqual(result.keys);
    expect(result.keys.length).toBeGreaterThan(30);
  }, 90_000);

  it("the check itself notices a missing rewrite (the C-family modes)", () => {
    const result = probe(false);
    expect(result.failures.filter((f) => f.frozen).map((f) => f.step)).toContain("java");
  }, 90_000);
});

describe("Markdown plug-ins under a frozen Object.prototype (T-INV-66)", () => {
  it("markdown-it-footnote and prosemirror-inputrules load; the editable preview parses, edits and writes", () => {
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
    expect(result.done).toEqual(["load model", "load structure", "round trip", "edit a table"]);
  }, 90_000);
});
