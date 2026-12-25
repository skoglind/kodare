// Stored widths are the user's preference, effective widths what fits the window. Drag functions
// take the layout at the start of the drag on every move, so a side panel collapsed during a
// gesture reopens when the pointer moves back out. The edge handles of collapsed panels take no
// layout width.
import type { Layout, TerminalRole } from "../ipc/types";

export type { Layout, TerminalRole };

const SIDE_MIN = 160;
const CENTER_MIN = 400;
const TERMINAL_MIN = 80;
const SPLITTER = 4;

export const DEFAULT_LAYOUT: Layout = {
  explorerWidth: 260,
  documentsWidth: 520,
  terminalSplit: 0.6,
  explorerVisible: true,
  documentsVisible: true,
  zoomedTerminal: null,
};

interface EffectiveWidths {
  explorer: number;
  documents: number;
  center: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

function splitterWidth(l: Layout): number {
  return (l.explorerVisible ? SPLITTER : 0) + (l.documentsVisible ? SPLITTER : 0);
}

/** Documents shrinks first, then Explorer, never below SIDE_MIN. */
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

const COLLAPSE_BELOW = SIDE_MIN / 2;

// Below COLLAPSE_BELOW the panel is hidden and its stored width kept.

/** Documents gives way first, as on window shrink. */
export function dragExplorer(start: Layout, windowWidth: number, width: number): Layout {
  if (width < COLLAPSE_BELOW) return { ...start, explorerVisible: false };
  const open = { ...start, explorerVisible: true };
  const documentsMin = open.documentsVisible ? SIDE_MIN : 0;
  const max = windowWidth - CENTER_MIN - splitterWidth(open) - documentsMin;
  return { ...open, explorerWidth: clamp(width, SIDE_MIN, Math.max(SIDE_MIN, max)) };
}

/** The Explorer keeps priority, as on window shrink. */
export function dragDocuments(start: Layout, windowWidth: number, width: number): Layout {
  if (width < COLLAPSE_BELOW) return { ...start, documentsVisible: false };
  const open = { ...start, documentsVisible: true };
  const { explorer } = effectiveWidths(open, windowWidth);
  const max = windowWidth - CENTER_MIN - splitterWidth(open) - explorer;
  return { ...open, documentsWidth: clamp(width, SIDE_MIN, Math.max(SIDE_MIN, max)) };
}

/** [upper, lower]. A pane hidden by a zoom keeps these: a terminal is never resized to 0. */
export function terminalHeights(l: Layout, height: number): [number, number] {
  const usable = Math.max(0, height - SPLITTER);
  if (usable < 2 * TERMINAL_MIN) return [usable / 2, usable / 2];
  const upper = clamp(Math.round(l.terminalSplit * usable), TERMINAL_MIN, usable - TERMINAL_MIN);
  return [upper, usable - upper];
}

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

export const toggleZoom = (l: Layout, role: TerminalRole): Layout => ({
  ...l,
  zoomedTerminal: l.zoomedTerminal === role ? null : role,
});
