// The keys of a tree that is one Tab stop: the same in the Explorer, a file shown as a tree and the save dialog's folders.

export interface TreeRow {
  depth: number;
  expandable: boolean;
  expanded: boolean;
  /** Open whatever the user does. */
  staysOpen?: boolean;
  /** Enter opens it. */
  opens?: boolean;
}

/** `at`: the row it is about, in the rows given. */
export interface TreeStep {
  kind: "select" | "expand" | "collapse" | "open";
  at: number;
}

/** What `key`, without modifiers, does on the row `at` (-1: none is chosen). `page`: the rows of one page. */
export function treeStep(
  rows: readonly TreeRow[],
  at: number,
  key: string,
  page: number,
): TreeStep | null {
  const last = rows.length - 1;
  if (last < 0) return null;
  const row = rows[at];
  const select = (i: number): TreeStep | null => (rows[i] ? { kind: "select", at: i } : null);
  switch (key) {
    case "ArrowDown":
      return select(at + 1);
    case "ArrowUp":
      return select(row ? at - 1 : last);
    case "Home":
      return select(0);
    case "End":
      return select(last);
    case "PageDown":
      return select(row ? Math.min(last, at + Math.max(1, page)) : 0);
    case "PageUp":
      return select(row ? Math.max(0, at - Math.max(1, page)) : 0);
  }
  if (!row) return null;
  const closes = row.expanded && !row.staysOpen;
  switch (key) {
    case "ArrowRight":
      if (!row.expandable) return null;
      if (!row.expanded) return { kind: "expand", at };
      return (rows[at + 1]?.depth ?? 0) > row.depth ? select(at + 1) : null;
    case "ArrowLeft":
      if (closes) return { kind: "collapse", at };
      for (let i = at - 1; i >= 0; i--) if (rows[i]!.depth < row.depth) return select(i);
      return null;
    case "Enter":
      if (row.opens) return { kind: "open", at };
      if (!row.expandable) return null;
      if (!row.expanded) return { kind: "expand", at };
      return closes ? { kind: "collapse", at } : null;
    default:
      return null;
  }
}
