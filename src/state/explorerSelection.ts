// Explorer multi-selection and type-ahead (T-INV-60, UX-14) as pure functions. The tree keeps one `TreeSelection`:
// the row the keyboard is on (`focus`, the tree's aria-activedescendant), where a Shift range starts (`anchor`) and
// the selected paths. A plain click or arrow key selects one row; Ctrl+click / Ctrl+Space toggles a row, Shift+click /
// Shift+arrows select the range from the anchor, Ctrl+A selects every visible row (WAI-ARIA tree, multi-select).
import { displayName, isWithin } from "./wirePath";

export interface TreeSelection {
  /** The row the keyboard is on; it may be unselected after Ctrl+Space / Ctrl+click took it out. */
  focus: string | null;
  /** Where Shift+click / Shift+arrows start their range. */
  anchor: string | null;
  /** The selected paths. */
  paths: readonly string[];
}

export const NO_SELECTION: TreeSelection = { focus: null, anchor: null, paths: [] };

/** One row selected (a plain click or arrow key), or nothing. */
export function selectOnly(path: string | null): TreeSelection {
  return path === null ? NO_SELECTION : { focus: path, anchor: path, paths: [path] };
}

/** Several rows selected (what a move or paste of several made); the first is the focus and the anchor. */
export function selectMany(paths: readonly string[]): TreeSelection {
  const first = paths[0] ?? null;
  return paths.length === 0 ? NO_SELECTION : { focus: first, anchor: first, paths: [...paths] };
}

/** Ctrl+click / Ctrl+Space: the row joins or leaves the selection; it becomes the focus and the anchor. */
export function toggleSelected(sel: TreeSelection, path: string): TreeSelection {
  const paths = sel.paths.includes(path)
    ? sel.paths.filter((p) => p !== path)
    : [...sel.paths, path];
  return { focus: path, anchor: path, paths };
}

/** Moves the focus without changing what is selected (Ctrl+Up / Ctrl+Down). */
export function moveFocus(sel: TreeSelection, path: string): TreeSelection {
  return { ...sel, focus: path };
}

/**
 * Shift+click / Shift+arrows: the rows from the anchor to `to` (in the shown order `order`) are the selection; the
 * focus moves to `to` and the anchor stays. Without an anchor that is shown, `to` alone is selected.
 */
export function extendTo(sel: TreeSelection, order: readonly string[], to: string): TreeSelection {
  const end = order.indexOf(to);
  if (end < 0) return sel;
  const anchor = sel.anchor ?? sel.focus;
  const start = anchor === null ? -1 : order.indexOf(anchor);
  if (start < 0) return selectOnly(to);
  const [a, b] = start <= end ? [start, end] : [end, start];
  return { focus: to, anchor, paths: order.slice(a, b + 1) };
}

/** Ctrl+A: every shown row; the focus stays (the first row without one). */
export function selectAll(sel: TreeSelection, order: readonly string[]): TreeSelection {
  if (order.length === 0) return sel;
  const focus = sel.focus !== null && order.includes(sel.focus) ? sel.focus : order[0]!;
  return { focus, anchor: focus, paths: [...order] };
}

/** Whether `path` is selected. */
export const isSelected = (sel: TreeSelection, path: string): boolean => sel.paths.includes(path);

/** More than one row is selected: the menu and the keys act on all of them. */
export const isMulti = (sel: TreeSelection): boolean => sel.paths.length > 1;

/**
 * The selection without the paths no longer shown (collapsed, deleted, hidden by "Show excluded"); the same object
 * when nothing changed, so a caller can skip the update.
 */
export function pruneSelection(sel: TreeSelection, shown: ReadonlySet<string>): TreeSelection {
  const focus = sel.focus !== null && !shown.has(sel.focus) ? null : sel.focus;
  const anchor = sel.anchor !== null && !shown.has(sel.anchor) ? null : sel.anchor;
  const paths = sel.paths.filter((p) => shown.has(p));
  if (focus === sel.focus && anchor === sel.anchor && paths.length === sel.paths.length) return sel;
  return { focus, anchor, paths };
}

/**
 * The selected paths an operation acts on (move, copy, trash): in the shown order, without those inside another
 * selected folder (moving the folder moves them).
 */
export function topLevel(paths: readonly string[], order: readonly string[]): string[] {
  const chosen = new Set(paths);
  const inOrder = order.filter((p) => chosen.has(p));
  return inOrder.filter((p) => !inOrder.some((q) => q !== p && isWithin(p, q)));
}

/** How long typed characters keep adding to the type-ahead text (ms). */
export const TYPE_AHEAD_MS = 700;

/**
 * Type-ahead: the next shown row (after the focus, wrapping) whose name starts with `typed`, ignoring case. One
 * character, or the same character repeated, steps through the rows starting with it; a longer text first tries the
 * focused row itself, so typing "ma" after "m" stays on "main.rs".
 */
export function typeAheadMatch(
  rows: readonly { path: string; name: string }[],
  focus: string | null,
  typed: string,
): string | null {
  if (typed === "" || rows.length === 0) return null;
  const lower = typed.toLowerCase();
  const repeated = [...lower].every((c) => c === lower[0]);
  const query = repeated ? lower[0]! : lower;
  const at = rows.findIndex((r) => r.path === focus);
  const from = at < 0 ? 0 : repeated ? at + 1 : at;
  for (let n = 0; n < rows.length; n++) {
    const row = rows[(from + n) % rows.length]!;
    if (displayName(row.name).toLowerCase().startsWith(query)) return row.path;
  }
  return null;
}
