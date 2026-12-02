// Editing rules of the editable Markdown preview (T-CHG-10, D-087): its keys, and raw blocks kept read-only.
// Creating structure (input rules, tables, heading keys): structure.ts (T-INV-66).
import { chainCommands, toggleMark } from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import { undoInputRule } from "prosemirror-inputrules";
import type { Node as PMNode, ResolvedPos } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import { NodeSelection, Plugin, type Command, type EditorState } from "prosemirror-state";
import { schema } from "./model";
import {
  cellEnter,
  fenceOnEnter,
  goCell,
  noBreakInCell,
  tableOnEnter,
  toggleHeading,
} from "./structure";

const isRaw = (n: PMNode | null | undefined) => n?.type === schema.nodes.raw;

/** Raw blocks are read-only (REQ-DOC-07a): a change that removes or replaces one is not applied (F-M13-R-02). A copy
 * pasted elsewhere keeps the original's id, so it may be removed again. */
export const protectRaw = new Plugin({
  filterTransaction(tr, state) {
    if (!tr.docChanged) return true;
    const ids = new Set<unknown>();
    tr.doc.forEach((n) => {
      if (isRaw(n)) ids.add(n.attrs.bid);
    });
    let kept = true;
    state.doc.forEach((n) => {
      if (isRaw(n) && !ids.has(n.attrs.bid)) kept = false;
    });
    return kept;
  },
});

/** The top-level block's position when the caret is at the very start (`side` -1) or end (1) of it. */
function topEdge(state: EditorState, side: -1 | 1): number | null {
  const { $cursor } = state.selection as { $cursor?: ResolvedPos };
  if (!$cursor || $cursor.depth < 1) return null;
  for (let d = $cursor.depth; d >= 1; d--) {
    const atEdge = side < 0 ? $cursor.pos === $cursor.start(d) : $cursor.pos === $cursor.end(d);
    if (!atEdge) return null;
    if (d > 1) {
      const index = $cursor.index(d - 1);
      if (side < 0 ? index !== 0 : index !== $cursor.node(d - 1).childCount - 1) return null;
    }
  }
  return side < 0 ? $cursor.before(1) : $cursor.after(1);
}

/** Backspace at the start of the block after a raw block (Delete at the end of the one before) selects it. */
const selectRaw =
  (side: -1 | 1): Command =>
  (state, dispatch) => {
    const edge = topEdge(state, side);
    if (edge === null) return false;
    const $edge = state.doc.resolve(edge);
    const neighbour = side < 0 ? $edge.nodeBefore : $edge.nodeAfter;
    if (!isRaw(neighbour)) return false;
    dispatch?.(
      state.tr.setSelection(
        NodeSelection.create(state.doc, side < 0 ? edge - neighbour!.nodeSize : edge),
      ),
    );
    return true;
  };

/** The editor's keys before ProseMirror's base keymap (AC-CHG10-02; structure: structure.ts, T-INV-66). */
export const KEYS: Record<string, Command> = {
  Backspace: chainCommands(undoInputRule, selectRaw(-1)),
  Delete: selectRaw(1),
  "Mod-z": undo,
  "Mod-y": redo,
  "Mod-Shift-z": redo,
  "Mod-b": toggleMark(schema.marks.strong),
  "Mod-i": toggleMark(schema.marks.em),
  "Mod-e": toggleMark(schema.marks.code),
  Enter: chainCommands(
    cellEnter,
    tableOnEnter,
    fenceOnEnter,
    splitListItem(schema.nodes.list_item),
  ),
  "Shift-Enter": noBreakInCell,
  "Mod-Enter": noBreakInCell,
  Tab: chainCommands(goCell(1), sinkListItem(schema.nodes.list_item)),
  "Shift-Tab": chainCommands(goCell(-1), liftListItem(schema.nodes.list_item)),
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`Mod-Alt-${n}`, toggleHeading(n)])),
};
