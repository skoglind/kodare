// Layout model: pure functions implementing the clamp rules of AC-M1-01..06 and AC-M1-27.
// Stored widths are the user's preference; effective widths are what fits the current window.
//
// Drag functions take the layout at the start of the drag (`start`) and the pointer-derived size, and are called
// on every pointer move with that same `start`, so a side panel collapsed during a gesture reopens when the pointer
// moves back out (AC-M1-27). The terminal split gives the same result for the start or the current layout.
//
// Splitters are 4 px wide (D-008). The reopen handles at the left/right window edge for a collapsed Explorer /
// Documents panel are overlays and take no layout width (D-007).
import type { Layout, TerminalRole } from "../ipc/types";

export type { Layout, TerminalRole };

export const SIDE_MIN = 160;
export const CENTER_MIN = 400;
export const TERMINAL_MIN = 80;
export const SPLITTER = 4;

export const DEFAULT_LAYOUT: Layout = {
  explorerWidth: 260,
  documentsWidth: 520,
  terminalSplit: 0.6,
  explorerVisible: true,
  documentsVisible: true,
  zoomedTerminal: null,
};

export interface EffectiveWidths {
  explorer: number;
  documents: number;
  center: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

function splitterWidth(l: Layout): number {
  return (l.explorerVisible ? SPLITTER : 0) + (l.documentsVisible ? SPLITTER : 0);
}

/** Widths that fit `windowWidth`: Documents shrinks first, then Explorer, never below SIDE_MIN. */
export function effectiveWidths(l: Layout, windowWidth: number): EffectiveWidths {
  const available = windowWidth - CENTER_MIN - splitterWidth(l);
  let explorer = l.explorerVisible ? Math.max(SIDE_MIN, l.explorerWidth) : 0;
  let documents = l.documentsVisible ? Math.max(SIDE_MIN, l.documentsWidth) : 0;
  if (explorer + documents > available && l.documentsVisible) {
    documents = Math.max(SIDE_MIN, available - explorer);
  }
  if (explorer + documents > available && l.explorerVisible) {
    explorer = Math.max(SIDE_MIN, available - documents);
  }
  const center = Math.max(0, windowWidth - explorer - documents - splitterWidth(l));
  return { explorer, documents, center };
}

/** Dragging a side panel's boundary so it would be narrower than this collapses the panel (AC-M1-27). */
export const COLLAPSE_BELOW = SIDE_MIN / 2;

// Both side-panel drags: below COLLAPSE_BELOW the panel collapses (hidden; stored width kept, so showing it again
// restores it). Otherwise it is visible — a drag starting from a collapsed panel's edge handle reopens it — and its
// width is clamped to [SIDE_MIN, max].

/**
 * Layout while dragging the Explorer boundary so the panel would be `width` px wide. The Explorer may grow until
 * the centre is at CENTER_MIN and a visible Documents panel is at SIDE_MIN: Documents gives way first, as on window
 * shrink (AC-M1-03).
 */
export function dragExplorer(start: Layout, windowWidth: number, width: number): Layout {
  if (width < COLLAPSE_BELOW) return { ...start, explorerVisible: false };
  const open = { ...start, explorerVisible: true };
  const documentsMin = open.documentsVisible ? SIDE_MIN : 0;
  const max = windowWidth - CENTER_MIN - splitterWidth(open) - documentsMin;
  return { ...open, explorerWidth: clamp(width, SIDE_MIN, Math.max(SIDE_MIN, max)) };
}

/**
 * Layout while dragging the Documents boundary so the panel would be `width` px wide. It may grow until the centre
 * is at CENTER_MIN next to the Explorer's effective width (the Explorer keeps priority, as on window shrink).
 */
export function dragDocuments(start: Layout, windowWidth: number, width: number): Layout {
  if (width < COLLAPSE_BELOW) return { ...start, documentsVisible: false };
  const open = { ...start, documentsVisible: true };
  const { explorer } = effectiveWidths(open, windowWidth);
  const max = windowWidth - CENTER_MIN - splitterWidth(open) - explorer;
  return { ...open, documentsWidth: clamp(width, SIDE_MIN, Math.max(SIDE_MIN, max)) };
}

/**
 * [upper, lower] terminal heights for a centre column of `height` px, from the split. Zoom is applied by the
 * caller: the zoomed pane fills the whole area and the other keeps these dimensions while hidden (a hidden
 * terminal is never resized to 0).
 */
export function terminalHeights(l: Layout, height: number): [number, number] {
  const usable = Math.max(0, height - SPLITTER);
  if (usable < 2 * TERMINAL_MIN) return [usable / 2, usable / 2];
  const upper = clamp(Math.round(l.terminalSplit * usable), TERMINAL_MIN, usable - TERMINAL_MIN);
  return [upper, usable - upper];
}

/** Layout while dragging the terminal boundary so the upper terminal is `upperHeight` px. */
export function dragTerminalSplit(start: Layout, height: number, upperHeight: number): Layout {
  const usable = height - SPLITTER;
  if (usable < 2 * TERMINAL_MIN) return start;
  const upper = clamp(upperHeight, TERMINAL_MIN, usable - TERMINAL_MIN);
  return { ...start, terminalSplit: upper / usable };
}

export const toggleExplorer = (l: Layout): Layout => ({
  ...l,
  explorerVisible: !l.explorerVisible,
});
export const toggleDocuments = (l: Layout): Layout => ({
  ...l,
  documentsVisible: !l.documentsVisible,
});

/** Zooms `role`, or restores the split if `role` is already zoomed. */
export const toggleZoom = (l: Layout, role: TerminalRole): Layout => ({
  ...l,
  zoomedTerminal: l.zoomedTerminal === role ? null : role,
});
