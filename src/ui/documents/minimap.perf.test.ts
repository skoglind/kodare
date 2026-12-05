// The minimap's budget (TASK-000096): a frame of a 50 MiB text (the read limit) is drawn in a few milliseconds, at its
// start, middle and end, because only the lines the minimap shows are read. A wall-clock budget, so it runs only in
// `npm run test:perf`; the gate's check counts the lines drawn (minimap.test.tsx).
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { bestTime } from "../../test/timing";
import { drawMinimapLines, minimapGeometry, type MinimapPainter } from "./minimap";

describe("minimap budget (TASK-000096)", () => {
  it("draws a frame of a 50 MiB text in under 10 ms", () => {
    const line = "  const value = compute(alpha, beta) + 42; // a comment of some length\n";
    const doc = line.repeat(Math.ceil((50 * 1024 * 1024) / line.length));
    const state = EditorState.create({ doc });
    const lines = state.doc.lines;
    const ctx: MinimapPainter = { fillStyle: "", fillRect: () => undefined };
    const colors = ["#888", "a", "b", "c", "d", "e", "f", "g", "h"];
    for (const share of [0, 0.5, 1]) {
      const height = 1200;
      const maxScroll = lines * 18;
      const top = share * (lines - 60);
      const g = minimapGeometry({
        lines,
        height,
        scrollTop: share * maxScroll,
        maxScroll,
        top,
        bottom: top + 60,
      });
      drawMinimapLines(ctx, state, g, height, colors); // warm-up (JIT)
      expect(bestTime(() => drawMinimapLines(ctx, state, g, height, colors), 10)).toBeLessThan(10);
    }
  });
});
