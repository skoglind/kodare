// @vitest-environment node
// Architecture boundary: only src/ipc/ may import Tauri APIs (architecture.md "Boundaries").
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..", "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe("frontend IPC boundary", () => {
  it("no module outside src/ipc imports @tauri-apps/*", () => {
    const offenders = sourceFiles(src)
      .filter((f) => !relative(src, f).startsWith("ipc/"))
      .filter((f) =>
        /from\s+["']@tauri-apps\/|import\(\s*["']@tauri-apps\//.test(readFileSync(f, "utf8")),
      )
      .map((f) => relative(src, f));
    expect(offenders).toEqual([]);
  });
});
