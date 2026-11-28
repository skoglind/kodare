// T-M1-04 — expected values computed by hand from AC-M1-02/03/04/06 (not from the implementation).
// Constants from the AC: side panel min 160 px, centre min 400 px, terminal min 80 px, side panels collapse below 80 px.
// Splitters are 4 px wide (D-008).
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYOUT,
  dragDocuments,
  dragExplorer,
  dragTerminalSplit,
  effectiveWidths,
  terminalHeights,
  toggleDocuments,
  toggleExplorer,
  toggleZoom,
  type Layout,
} from "./layout";

const layout = (patch: Partial<Layout> = {}): Layout => ({ ...DEFAULT_LAYOUT, ...patch });

describe("effectiveWidths (AC-M1-03)", () => {
  // Defaults: explorer 260, documents 520, both visible → two splitters (8 px).
  it("uses stored widths when everything fits", () => {
    expect(effectiveWidths(layout(), 1400)).toEqual({ explorer: 260, documents: 520, center: 612 });
  });

  it("shrinks Documents first to keep the centre at 400", () => {
    // available for sides = 1000 - 400 - 8 = 592; documents = 592 - 260 = 332
    expect(effectiveWidths(layout(), 1000)).toEqual({ explorer: 260, documents: 332, center: 400 });
  });

  it("then shrinks Explorer once Documents is at its 160 minimum", () => {
    // available = 800 - 408 = 392; documents 160; explorer = 392 - 160 = 232
    expect(effectiveWidths(layout(), 800)).toEqual({ explorer: 232, documents: 160, center: 400 });
  });

  it("never shrinks visible side panels below 160 even if the centre must go below 400", () => {
    expect(effectiveWidths(layout(), 700)).toEqual({ explorer: 160, documents: 160, center: 372 });
  });

  // "Returns to stored widths when the window grows" holds by construction: effectiveWidths never changes the
  // stored widths (asserted below) and is a function of stored widths + window width only.
  it("never changes stored widths", () => {
    const l = layout();
    effectiveWidths(l, 700);
    expect(l).toEqual(DEFAULT_LAYOUT);
  });

  it("is exact at the boundaries", () => {
    // 260 + 520 + 400 + 8 = 1188 fits exactly; one pixel less comes out of Documents.
    expect(effectiveWidths(layout(), 1188)).toEqual({ explorer: 260, documents: 520, center: 400 });
    expect(effectiveWidths(layout(), 1187)).toEqual({ explorer: 260, documents: 519, center: 400 });
    // 160 + 160 + 400 + 8 = 728: both sides at their minimum, centre exactly 400.
    expect(effectiveWidths(layout(), 728)).toEqual({ explorer: 160, documents: 160, center: 400 });
  });

  it("with Documents hidden only one splitter counts and the Explorer shrinks alone", () => {
    // available = 800 - 400 - 4 = 396 ≥ 260 → Explorer keeps 260, centre = 800 - 260 - 4 = 536
    expect(effectiveWidths(layout({ documentsVisible: false }), 800)).toEqual({
      explorer: 260,
      documents: 0,
      center: 536,
    });
    // available = 600 - 404 = 196 → Explorer 196, centre 400
    expect(effectiveWidths(layout({ documentsVisible: false, explorerWidth: 300 }), 600)).toEqual({
      explorer: 196,
      documents: 0,
      center: 400,
    });
  });

  it("never reports a negative centre (unmeasured window)", () => {
    expect(effectiveWidths(layout(), 0).center).toBe(0);
  });

  it("hidden panels take no space and need no splitter", () => {
    expect(effectiveWidths(layout({ explorerVisible: false }), 900)).toEqual({
      explorer: 0,
      documents: 496, // 900 - 400 - 4
      center: 400,
    });
    expect(
      effectiveWidths(layout({ explorerVisible: false, documentsVisible: false }), 900),
    ).toEqual({
      explorer: 0,
      documents: 0,
      center: 900,
    });
  });

  it("raises stored widths below the 160 minimum", () => {
    expect(effectiveWidths(layout({ explorerWidth: 50 }), 1400).explorer).toBe(160);
  });
});

describe("dragging side panel boundaries (AC-M1-01, AC-M1-03)", () => {
  it("explorer width follows the drag within [160, room left by the centre and Documents' minimum]", () => {
    // max explorer = 1400 - 400 - 8 - 160 = 832
    expect(dragExplorer(layout(), 1400, 300).explorerWidth).toBe(300);
    expect(dragExplorer(layout(), 1400, 600).explorerWidth).toBe(600);
    expect(dragExplorer(layout(), 1400, 900).explorerWidth).toBe(832);
    expect(dragExplorer(layout(), 1400, 100).explorerWidth).toBe(160);
    // At 600 Documents shows 1400 - 408 - 600 = 392 (stored 520 kept for when there is room again).
    expect(effectiveWidths(dragExplorer(layout(), 1400, 600), 1400)).toEqual({
      explorer: 600,
      documents: 392,
      center: 400,
    });
  });

  it("documents width follows the drag within [160, room left by the centre]", () => {
    // max documents = 1400 - 400 - 8 - 260 = 732
    expect(dragDocuments(layout(), 1400, 600).documentsWidth).toBe(600);
    expect(dragDocuments(layout(), 1400, 900).documentsWidth).toBe(732);
    expect(dragDocuments(layout(), 1400, 80).documentsWidth).toBe(160);
  });

  it("Explorer can grow in a narrow window; Documents gives way down to its minimum", () => {
    // W = 1000: Documents is already shrunk to 332. Max explorer = 1000 - 400 - 8 - 160 = 432.
    const wider = dragExplorer(layout(), 1000, 400);
    expect(wider.explorerWidth).toBe(400);
    // available 592 → documents 592 - 400 = 192
    expect(effectiveWidths(wider, 1000)).toEqual({ explorer: 400, documents: 192, center: 400 });
    expect(dragExplorer(layout(), 1000, 500).explorerWidth).toBe(432);
  });

  it("an Explorer drag in and back out does not ratchet the width down", () => {
    const start = layout();
    const inward = dragExplorer(start, 1000, 250);
    expect(inward.explorerWidth).toBe(250);
    expect(dragExplorer(start, 1000, 300).explorerWidth).toBe(300);
    expect(dragExplorer(inward, 1000, 300).explorerWidth).toBe(300);
  });

  it("with Documents hidden the Explorer may take all room left by the centre", () => {
    // max = 1000 - 400 - 4 = 596
    expect(dragExplorer(layout({ documentsVisible: false }), 1000, 900).explorerWidth).toBe(596);
  });

  it("dragging one panel never changes the other panel's stored width", () => {
    expect(dragExplorer(layout(), 1400, 600).documentsWidth).toBe(520);
    expect(dragDocuments(layout(), 1400, 900).explorerWidth).toBe(260);
  });
});

describe("collapsing the Explorer by dragging (AC-M1-27)", () => {
  it("collapses below 80 px, keeping its stored width and leaving Documents untouched", () => {
    expect(dragExplorer(layout(), 1400, 79)).toEqual(layout({ explorerVisible: false }));
    expect(dragExplorer(layout(), 1400, 0)).toEqual(layout({ explorerVisible: false }));
  });

  it("snaps to the 160 px minimum from 80 px up to 160 px", () => {
    expect(dragExplorer(layout(), 1400, 80)).toEqual(layout({ explorerWidth: 160 }));
    expect(dragExplorer(layout(), 1400, 159)).toEqual(layout({ explorerWidth: 160 }));
  });

  it("dragging back out in the same gesture reopens it at the pointer width", () => {
    const start = layout();
    expect(dragExplorer(start, 1400, 30).explorerVisible).toBe(false);
    expect(dragExplorer(start, 1400, 350)).toEqual(layout({ explorerWidth: 350 }));
  });

  it("dragging from the edge of a collapsed Explorer reopens it, clamped as usual", () => {
    const collapsed = layout({ explorerVisible: false });
    expect(dragExplorer(collapsed, 1400, 300)).toEqual(layout({ explorerWidth: 300 }));
    // max = 1400 - 400 - 8 (both splitters once reopened) - 160 = 832
    expect(dragExplorer(collapsed, 1400, 2000)).toEqual(layout({ explorerWidth: 832 }));
    expect(dragExplorer(collapsed, 1400, 50)).toEqual(collapsed);
  });

  it("showing a collapsed Explorer again restores the width it had before the drag", () => {
    const collapsed = dragExplorer(layout({ explorerWidth: 310 }), 1400, 10);
    expect(toggleExplorer(collapsed)).toEqual(layout({ explorerWidth: 310 }));
  });

  it("both panels can be collapsed; the centre then takes the whole width", () => {
    const both = dragDocuments(dragExplorer(layout(), 1400, 10), 1400, 10);
    expect(effectiveWidths(both, 1400)).toEqual({ explorer: 0, documents: 0, center: 1400 });
  });
});

describe("collapsing Documents by dragging (AC-M1-27)", () => {
  // Collapse threshold = half the side panel minimum = 80 px.
  it("collapses below 80 px, keeping the stored width and the Explorer untouched", () => {
    expect(dragDocuments(layout(), 1400, 79)).toEqual(layout({ documentsVisible: false }));
    expect(dragDocuments(layout(), 1400, 0)).toEqual(layout({ documentsVisible: false }));
  });

  it("snaps to the 160 px minimum from 80 px up to 160 px", () => {
    expect(dragDocuments(layout(), 1400, 80)).toEqual(layout({ documentsWidth: 160 }));
    expect(dragDocuments(layout(), 1400, 120)).toEqual(layout({ documentsWidth: 160 }));
    expect(dragDocuments(layout(), 1400, 160)).toEqual(layout({ documentsWidth: 160 }));
  });

  it("dragging back out in the same gesture reopens it at the pointer width", () => {
    const start = layout();
    expect(dragDocuments(start, 1400, 40).documentsVisible).toBe(false);
    expect(dragDocuments(start, 1400, 300)).toEqual(layout({ documentsWidth: 300 }));
  });

  it("dragging from the edge of a collapsed panel reopens it, clamped as usual", () => {
    const collapsed = layout({ documentsVisible: false });
    expect(dragDocuments(collapsed, 1400, 300)).toEqual(layout({ documentsWidth: 300 }));
    // max = 1400 - 400 - 8 (both splitters once reopened) - 260 = 732
    expect(dragDocuments(collapsed, 1400, 2000)).toEqual(layout({ documentsWidth: 732 }));
    expect(dragDocuments(collapsed, 1400, 50)).toEqual(collapsed);
  });

  it("showing a collapsed panel again restores the width it had before the drag", () => {
    const collapsed = dragDocuments(layout({ documentsWidth: 450 }), 1400, 10);
    expect(toggleDocuments(collapsed)).toEqual(layout({ documentsWidth: 450 }));
  });
});

describe("terminal split (AC-M1-04)", () => {
  // Centre height 600 → 596 px for the two terminals after the 4 px splitter.
  it("splits by the stored ratio", () => {
    const [upper, lower] = terminalHeights(layout({ terminalSplit: 0.5 }), 600);
    expect(upper).toBe(298);
    expect(lower).toBe(298);
  });

  it("keeps each terminal at least 80 px tall", () => {
    expect(terminalHeights(layout({ terminalSplit: 0.01 }), 600)).toEqual([80, 516]);
    expect(terminalHeights(layout({ terminalSplit: 0.99 }), 600)).toEqual([516, 80]);
  });

  it("a split drag in several moves only depends on the last pointer position", () => {
    const start = layout();
    const moved = dragTerminalSplit(start, 600, 100);
    expect(dragTerminalSplit(start, 600, 298).terminalSplit).toBeCloseTo(0.5);
    expect(dragTerminalSplit(moved, 600, 298).terminalSplit).toBeCloseTo(0.5);
  });

  it("drag stores a ratio clamped to the same bounds", () => {
    expect(dragTerminalSplit(layout(), 600, 298).terminalSplit).toBeCloseTo(0.5);
    expect(dragTerminalSplit(layout(), 600, 700).terminalSplit).toBeCloseTo(516 / 596);
    expect(dragTerminalSplit(layout(), 600, 0).terminalSplit).toBeCloseTo(80 / 596);
  });

  it("splits evenly when there is not room for two minimum-height terminals", () => {
    expect(terminalHeights(layout({ terminalSplit: 0.9 }), 120)).toEqual([58, 58]);
  });
});

describe("visibility and zoom (AC-M1-02, AC-M1-06)", () => {
  it("toggling a panel flips only its visibility; stored widths are unchanged", () => {
    const hidden = toggleExplorer(layout());
    expect(hidden).toEqual(layout({ explorerVisible: false }));
    expect(toggleExplorer(hidden)).toEqual(layout());
    expect(toggleDocuments(layout())).toEqual(layout({ documentsVisible: false }));
  });

  it("zoom toggles the focused terminal and restores the split on repeat", () => {
    const zoomed = toggleZoom(layout(), "claude");
    expect(zoomed.zoomedTerminal).toBe("claude");
    expect(zoomed.terminalSplit).toBe(DEFAULT_LAYOUT.terminalSplit);
    expect(toggleZoom(zoomed, "claude").zoomedTerminal).toBeNull();
    expect(toggleZoom(zoomed, "personal").zoomedTerminal).toBe("personal");
  });
});
