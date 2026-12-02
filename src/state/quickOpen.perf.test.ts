// The quick-open budget (AC-M3-41, F-T-M3-12-03): 50 000 paths filtered in under 50 ms. A wall-clock budget, so it
// runs only in `npm run test:perf` (vitest.perf.config.ts: one file at a time, Node, nothing else of Vitest's in
// parallel) and should be run on an otherwise quiet machine; the gate checks the scale relative to a calibration
// instead (quickOpen.test.ts, T-INV-70).
import { describe, expect, it } from "vitest";
import { bestTime } from "../test/timing";
import { filterFiles } from "./quickOpen";
import { deepPaths, shortPaths } from "./quickOpen.testkit";

// Shared CI runners are 2-3x slower than a developer machine and noisy: there an order-of-magnitude regression.
const onCi = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
  .CI;
const BUDGET_MS = onCi ? 150 : 50;
const RUNS = 20;

describe("quick open budget (AC-M3-41)", () => {
  it("filters 50 000 deep paths in under 50 ms (F-T-M3-12-03)", () => {
    const deep = deepPaths();
    for (const q of ["commonjsjs", "babelfile", "zzz"]) {
      filterFiles(deep, q); // warm-up (JIT)
      expect(
        bestTime(() => filterFiles(deep, q), RUNS),
        q,
      ).toBeLessThan(BUDGET_MS);
    }
  });

  it("filters 50 000 short paths in under 50 ms", () => {
    const short = shortPaths();
    filterFiles(short, "mod5file");
    expect(bestTime(() => filterFiles(short, "mod5file"), RUNS)).toBeLessThan(BUDGET_MS);
  });
});
