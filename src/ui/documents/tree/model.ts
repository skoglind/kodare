import type { TreeState } from "../../../state/documents";

export type { TreeState };

type ScalarType = "string" | "number" | "boolean" | "null" | "date" | "alias";
export type NodeType = "object" | "array" | ScalarType | "atrule" | "rule" | "decl";

export interface TreeNode {
  /** In CSS the rule's selectors, the at-rule's prelude or the property. */
  key: string | number;
  type: NodeType;
  /** As shown: a number's source text, a date in ISO form. */
  value?: string;
  children?: TreeNode[];
  /** 1-based; not known for TOML. */
  line?: number;
  /** CSS: `[start, end)` of the node's source text. */
  range?: [number, number];
  important?: boolean;
  colors?: string[];
}

export interface Tree {
  root: TreeNode;
  kind: "data" | "css";
}

import { MAX_FLIPS } from "../../../state/restore";

export const defaultTreeState = (): TreeState => ({
  all: true,
  flip: [],
  top: 0,
});

export const isContainer = (n: TreeNode): boolean => n.children !== undefined;

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** `.key`, `["odd key"]` or `[2]`; `first` omits the dot of a leading key. */
function pathStep(key: string | number, first: boolean): string {
  if (typeof key === "number") return `[${key}]`;
  if (IDENT.test(key)) return first ? key : `.${key}`;
  return `[${JSON.stringify(key)}]`;
}

/**
 * A character no selector holds, so `.a > .b` and `.b` nested in `.a` differ. Shown and copied as "
 * > ".
 */
const CSS_SEP = "\u001f";

/** The data path (`a.b[2]`), or for CSS the labels joined by `CSS_SEP`. */
function childId(parentId: string, node: TreeNode, kind: Tree["kind"], nth: number): string {
  if (kind === "data") return parentId + pathStep(node.key, parentId === "");
  const label = String(node.key) + (nth > 0 ? ` #${nth + 1}` : "");
  return parentId === "" ? label : parentId + CSS_SEP + label;
}

/** CSS labels repeated among siblings get " #2", " #3", …. */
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
  id: string;
  path: string;
  /** 1-based. */
  level: number;
  expanded: boolean;
  match: boolean;
  /** It leads to a match, whatever its own state: it cannot be collapsed then. */
  forced: boolean;
  /** 1-based, for aria-posinset / -setsize. */
  pos: number;
  size: number;
}

const lower = (s: string) => s.toLowerCase();

/** `q` is lower case. */
export function matches(node: TreeNode, q: string): boolean {
  if (lower(String(node.key)).includes(q)) return true;
  return node.value !== undefined && lower(node.value).includes(q);
}

/**
 * With a filter: the matching rows and their parents; below a matching container the children
 * follow the expanded state.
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

export function toggled(state: TreeState, id: string): TreeState {
  const flip = state.flip.includes(id) ? state.flip.filter((f) => f !== id) : [...state.flip, id];
  return { ...state, flip: flip.slice(-MAX_FLIPS) };
}

export function setOpen(state: TreeState, id: string, open: boolean): TreeState {
  const isOpen = state.all !== state.flip.includes(id);
  return isOpen === open ? state : toggled(state, id);
}

/** Numbers as written in the file, so large ones keep their digits. */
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

export function copyValue(node: TreeNode, kind: Tree["kind"], source: string): string {
  if (kind === "css") {
    if (node.type === "decl") return node.value ?? "";
    return node.range ? source.slice(node.range[0], node.range[1]) : String(node.key);
  }
  return isContainer(node) ? toJson(node, "") : (node.value ?? "");
}

export function sizeHint(node: TreeNode): string | null {
  const n = node.children?.length;
  if (n === undefined) return null;
  if (node.type === "object") return `{${n}}`;
  if (node.type === "array") return `[${n}]`;
  return String(n);
}
