import { isWithin } from "./wirePath";

export interface TreeSelection {
  /** It may be unselected after Ctrl+Space / Ctrl+click took it out. */
  focus: string | null;
  /** Where Shift+click / Shift+arrows start their range. */
  anchor: string | null;
  paths: readonly string[];
}

const NO_SELECTION: TreeSelection = { focus: null, anchor: null, paths: [] };

export function selectOnly(path: string | null): TreeSelection {
  return path === null ? NO_SELECTION : { focus: path, anchor: path, paths: [path] };
}

export function selectMany(paths: readonly string[]): TreeSelection {
  const first = paths[0] ?? null;
  return paths.length === 0 ? NO_SELECTION : { focus: first, anchor: first, paths: [...paths] };
}

export function toggleSelected(sel: TreeSelection, path: string): TreeSelection {
  const paths = sel.paths.includes(path)
    ? sel.paths.filter((p) => p !== path)
    : [...sel.paths, path];
  return { focus: path, anchor: path, paths };
}

export function moveFocus(sel: TreeSelection, path: string): TreeSelection {
  return { ...sel, focus: path };
}

/** In the shown order; without an anchor that is shown, `to` alone. */
export function extendTo(sel: TreeSelection, order: readonly string[], to: string): TreeSelection {
  const end = order.indexOf(to);
  if (end < 0) return sel;
  const anchor = sel.anchor ?? sel.focus;
  const start = anchor === null ? -1 : order.indexOf(anchor);
  if (start < 0) return selectOnly(to);
  const [a, b] = start <= end ? [start, end] : [end, start];
  return { focus: to, anchor, paths: order.slice(a, b + 1) };
}

export function selectAll(sel: TreeSelection, order: readonly string[]): TreeSelection {
  if (order.length === 0) return sel;
  const focus = sel.focus !== null && order.includes(sel.focus) ? sel.focus : order[0]!;
  return { focus, anchor: focus, paths: [...order] };
}

export const isMulti = (sel: TreeSelection): boolean => sel.paths.length > 1;

/** The same object when nothing changed, so a caller can skip the update. */
export function pruneSelection(sel: TreeSelection, shown: ReadonlySet<string>): TreeSelection {
  const focus = sel.focus !== null && !shown.has(sel.focus) ? null : sel.focus;
  const anchor = sel.anchor !== null && !shown.has(sel.anchor) ? null : sel.anchor;
  const paths = sel.paths.filter((p) => shown.has(p));
  if (focus === sel.focus && anchor === sel.anchor && paths.length === sel.paths.length) return sel;
  return { focus, anchor, paths };
}

/** Without those inside another selected folder: moving the folder moves them. */
export function topLevel(paths: readonly string[], order: readonly string[]): string[] {
  const chosen = new Set(paths);
  const inOrder = order.filter((p) => chosen.has(p));
  return inOrder.filter((p) => !inOrder.some((q) => q !== p && isWithin(p, q)));
}
