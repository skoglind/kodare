// The tree view's model (REQ-DOC-19, -21; AC-M4-17, -19; D-057): a parsed file as nodes, which nodes are expanded,
// the rows a filter keeps, and what "Copy value" / "Copy path" give. Pure; parsing is in parse.ts and css.ts, the
// view in TreeView.tsx.
import type { TreeState } from "../../../state/documents";

export type { TreeState };

export type ScalarType = "string" | "number" | "boolean" | "null" | "date" | "alias";
export type NodeType = "object" | "array" | ScalarType | "atrule" | "rule" | "decl";

export interface TreeNode {
  /** An object key, an array index, or (CSS) the rule's selectors / the at-rule's prelude / the property. */
  key: string | number;
  type: NodeType;
  /** A scalar as shown: a string's text, a number's source text, a date in ISO form; a declaration's value. */
  value?: string;
  children?: TreeNode[];
  /** 1-based line in the file, where known (not for TOML). */
  line?: number;
  /** CSS: `[start, end)` of the node's source text (Copy value). */
  range?: [number, number];
  /** CSS declarations: `!important`. */
  important?: boolean;
  /** CSS colours in the value (swatches). */
  colors?: string[];
}

/** The parsed file: a root container whose children are the top-level rows. */
export interface Tree {
  root: TreeNode;
  /** "data" (JSON, JSON Lines, YAML, TOML) or "css". */
  kind: "data" | "css";
}

import { MAX_FLIPS } from "../../../state/restore";

/** A tree opens fully expanded (D-064); `kind` is kept for callers. */
export const defaultTreeState = (_kind: Tree["kind"]): TreeState => ({
  all: true,
  flip: [],
  top: 0,
});

export const isContainer = (n: TreeNode): boolean => n.children !== undefined;

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** One step of a data path: `.key`, `["odd key"]` or `[2]`; `first` omits the dot of a leading key. */
export function pathStep(key: string | number, first: boolean): string {
  if (typeof key === "number") return `[${key}]`;
  if (IDENT.test(key)) return first ? key : `.${key}`;
  return `[${JSON.stringify(key)}]`;
}

/** Joins CSS labels in a row id: a character no selector holds, so `.a > .b` and `.b` nested in `.a` differ
 * (F-T-M4-11-07). Shown and copied as " > " (`Row.path`). */
const CSS_SEP = "\u001f";

/** A row's id: its data path (`a.b[2]`), or for CSS the labels (with an occurrence suffix) joined by `CSS_SEP`. */
export function childId(parentId: string, node: TreeNode, kind: Tree["kind"], nth: number): string {
  if (kind === "data") return parentId + pathStep(node.key, parentId === "");
  const label = String(node.key) + (nth > 0 ? ` #${nth + 1}` : "");
  return parentId === "" ? label : parentId + CSS_SEP + label;
}

/** The ids of a container's children, in order (CSS labels repeated among siblings get " #2", " #3", …). */
function childIds(parentId: string, node: TreeNode, kind: Tree["kind"]): string[] {
  const seen = new Map<string, number>();
  return (node.children ?? []).map((c) => {
    if (kind === "data") return childId(parentId, c, kind, 0);
    const k = String(c.key);
    const nth = seen.get(k) ?? 0;
    seen.set(k, nth + 1);
    return childId(parentId, c, kind, nth);
  });
}

export interface Row {
  node: TreeNode;
  /** Identifies the row (expanded state). */
  id: string;
  /** What "Copy path" gives: the data path, or the CSS labels joined by " > ". */
  path: string;
  /** 1-based nesting level (top-level rows are 1). */
  level: number;
  expanded: boolean;
  /** Whether the row itself matches the filter. */
  match: boolean;
  /** Shown open by the filter (it leads to a match), whatever its own state: it cannot be collapsed then. */
  forced: boolean;
  /** 1-based position among its parent's children, and their number (aria-posinset / -setsize). */
  pos: number;
  size: number;
}

const lower = (s: string) => s.toLowerCase();

/** Whether a node's own key or value contains `q` (lower case). */
export function matches(node: TreeNode, q: string): boolean {
  if (lower(String(node.key)).includes(q)) return true;
  return node.value !== undefined && lower(node.value).includes(q);
}

/**
 * The visible rows. Without a filter: the expanded containers' children. With a filter: the matching rows and their
 * parents (opened to show them); below a matching container its children follow the expanded state.
 */
export function visibleRows(
  tree: Tree,
  state: Pick<TreeState, "all" | "flip">,
  filter: string,
): Row[] {
  const flipped = new Set(state.flip);
  const isOpen = (id: string) => state.all !== flipped.has(id);
  const q = lower(filter.trim());
  const pathOf =
    tree.kind === "css" ? (id: string) => id.split(CSS_SEP).join(" > ") : (id: string) => id;
  const row = (
    node: TreeNode,
    id: string,
    level: number,
    i: number,
    parent: TreeNode,
    extra: Partial<Row>,
  ): Row => ({
    node,
    id,
    path: pathOf(id),
    level,
    expanded: false,
    match: false,
    forced: false,
    pos: i + 1,
    size: parent.children!.length,
    ...extra,
  });
  // Rows for a subtree as the expanded state has it (marking matches when filtering).
  const plain = (node: TreeNode, id: string, level: number, out: Row[]) => {
    const ids = childIds(id, node, tree.kind);
    node.children!.forEach((c, i) => {
      const cid = ids[i]!;
      const open = isContainer(c) && isOpen(cid);
      out.push(row(c, cid, level, i, node, { expanded: open, match: q !== "" && matches(c, q) }));
      if (open) plain(c, cid, level + 1, out);
    });
  };
  if (q === "") {
    const rows: Row[] = [];
    plain(tree.root, "", 1, rows);
    return rows;
  }
  // Returns the rows of `node`'s children that match or lead to a match.
  const search = (node: TreeNode, id: string, level: number): Row[] => {
    const out: Row[] = [];
    const ids = childIds(id, node, tree.kind);
    node.children!.forEach((c, i) => {
      const cid = ids[i]!;
      if (matches(c, q)) {
        const open = isContainer(c) && isOpen(cid);
        out.push(row(c, cid, level, i, node, { expanded: open, match: true }));
        if (open) plain(c, cid, level + 1, out);
        return;
      }
      if (!isContainer(c)) return;
      const below = search(c, cid, level + 1);
      if (below.length === 0) return;
      out.push(row(c, cid, level, i, node, { expanded: true, forced: true }));
      out.push(...below);
    });
    return out;
  };
  return search(tree.root, "", 1);
}

/** The state after a container's row was toggled. */
export function toggled(state: TreeState, id: string): TreeState {
  const flip = state.flip.includes(id) ? state.flip.filter((f) => f !== id) : [...state.flip, id];
  return { ...state, flip: flip.slice(-MAX_FLIPS) };
}

/** The state with a row expanded or collapsed. */
export function setOpen(state: TreeState, id: string, open: boolean): TreeState {
  const isOpen = state.all !== state.flip.includes(id);
  return isOpen === open ? state : toggled(state, id);
}

/** A data node as JSON text (numbers as written in the file, so large ones keep their digits). */
function toJson(node: TreeNode, indent: string): string {
  switch (node.type) {
    case "object":
    case "array": {
      const kids = node.children!;
      if (kids.length === 0) return node.type === "object" ? "{}" : "[]";
      const inner = indent + "  ";
      const items = kids.map((c) =>
        node.type === "object"
          ? `${inner}${JSON.stringify(String(c.key))}: ${toJson(c, inner)}`
          : `${inner}${toJson(c, inner)}`,
      );
      const [open, close] = node.type === "object" ? ["{", "}"] : ["[", "]"];
      return `${open}\n${items.join(",\n")}\n${indent}${close}`;
    }
    case "number":
    case "boolean":
    case "null":
      return node.value!;
    default:
      return JSON.stringify(node.value ?? "");
  }
}

/** "Copy value": a scalar's text as is, a container as JSON, a CSS node as its source text. */
export function copyValue(node: TreeNode, kind: Tree["kind"], source: string): string {
  if (kind === "css") {
    if (node.type === "decl") return node.value ?? "";
    return node.range ? source.slice(node.range[0], node.range[1]) : String(node.key);
  }
  return isContainer(node) ? toJson(node, "") : (node.value ?? "");
}

/** The size hint of a container: `{3}` for an object, `[3]` for an array, a count of rules for CSS. */
export function sizeHint(node: TreeNode): string | null {
  const n = node.children?.length;
  if (n === undefined) return null;
  if (node.type === "object") return `{${n}}`;
  if (node.type === "array") return `[${n}]`;
  return String(n);
}

/** Every container id below the root (tests). */
export function containerIds(tree: Tree): string[] {
  const out: string[] = [];
  const walk = (node: TreeNode, id: string) => {
    const ids = childIds(id, node, tree.kind);
    node.children!.forEach((c, i) => {
      if (!isContainer(c)) return;
      out.push(ids[i]!);
      walk(c, ids[i]!);
    });
  };
  walk(tree.root, "");
  return out;
}
