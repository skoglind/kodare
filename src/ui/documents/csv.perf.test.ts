// The CSV parse budget (F-M3-T-11): a 4 MB file is parsed in under 200 ms because the parser stops at the row cap.
// A wall-clock budget, so it runs only in `npm run test:perf` (see quickOpen.perf.test.ts); the gate's check is
// relative (csv.test.ts, T-INV-70).
import { describe, expect, it } from "vitest";
import { bestTime } from "../../test/timing";
import { parseCsv } from "./csv";

describe("CSV budget (F-M3-T-11)", () => {
  it("parses a 4 MB file in under 200 ms", () => {
    const text = "a,b,c,d\n".repeat(500_000);
    parseCsv(text); // warm-up (JIT)
    expect(bestTime(() => parseCsv(text), 10)).toBeLessThan(200);
  });
});
