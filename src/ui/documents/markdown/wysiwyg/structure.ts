// Creating structure in the editable Markdown preview (T-INV-66, DOC-20): Markdown's own shorthands turn into the
// blocks they write — `# ` … `###### ` a heading, `- ` / `* ` / `+ ` a list, `1. ` / `1) ` a numbered list, `> ` a
// quote, ```` ```lang ```` (then Space or Enter) a code block, `[ ] ` / `[x] ` at the start of a list item a task,
// `[text](url)` a link, `[^n]` a footnote reference, and a line `| a | b |` + Enter a table. Ctrl+Alt+1 … 6 make a
// heading of that level (again: back to a paragraph). In a table, Tab / Shift+Tab move between cells (Tab in the last cell adds a row), Enter moves
// down (in the last row it adds one; in an empty last row it leaves the table). Backspace right after a shorthand
// turned into a block undoes that.
import { setBlockType } from "prosemirror-commands";
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import type { Node as PMNode, NodeType, ResolvedPos } from "prosemirror-model";
import { TextSelection, type Command, type EditorState, type Transaction } from "prosemirror-state";
import { safeHref, schema } from "./model";

const N = schema.nodes;

/** A task marker typed at the start of a list item's first paragraph makes it a task item. */
const taskRule = new InputRule(/^\[([ xX])\]\s$/, (state, match, start, end) => {
  const $start = state.doc.resolve(start);
  if ($start.depth < 2) return null;
  const item = $start.node(-1);
  if (item.type !== N.list_item || $start.index(-1) !== 0) return null;
  return state.tr
    .delete(start, end)
    .setNodeMarkup($start.before(-1), undefined, { ...item.attrs, checked: match[1] !== " " });
});

/** `[text](url)` becomes a link once its `)` is typed (the same links the editor accepts elsewhere). */
const linkRule = new InputRule(/\[([^[\]]+)\]\(([^()\s]+)\)$/, (state, match, start, end) => {
  const href = safeHref(match[2]);
  if (href === null) return null;
  const marks = state.doc.resolve(start).marks();
  return state.tr.replaceWith(
    start,
    end,
    schema.text(match[1]!, [...marks, schema.marks.link.create({ href })]),
  );
});

/** `[^label]` becomes a footnote reference once its `]` is typed. */
const footnoteRule = new InputRule(/\[\^([^\]\s^]+)\]$/, (state, match, start, end) =>
  state.tr.replaceWith(start, end, N.footnote_ref.create({ label: match[1] })),
);

/** The input rules (a plug-in for the editor). */
export const structureRules = inputRules({
  rules: [
    textblockTypeInputRule(/^(#{1,6})\s$/, N.heading, (m) => ({ level: m[1]!.length })),
    wrappingInputRule(/^\s*([-+*])\s$/, N.bullet_list, (m) => ({ bullet: m[1], tight: true })),
    wrappingInputRule(
      /^(\d{1,9})([.)])\s$/,
      N.ordered_list,
      (m) => ({ order: Number(m[1]), delim: m[2], tight: true }),
      (m, node) => node.childCount + Number(node.attrs.order) === Number(m[1]),
    ),
    wrappingInputRule(/^\s*>\s$/, N.blockquote),
    textblockTypeInputRule(/^```([A-Za-z0-9_+#.-]*)\s$/, N.code_block, (m) => ({
      params: m[1] ?? "",
      markup: "```",
    })),
    taskRule,
    linkRule,
    footnoteRule,
  ],
});

/** Ctrl+Alt+<level>: the text block becomes a heading of that level, or a paragraph when it already is one. */
export const toggleHeading =
  (level: number): Command =>
  (state, dispatch) => {
    const { $from } = state.selection;
    const is = $from.parent.type === N.heading && $from.parent.attrs.level === level;
    return setBlockType(is ? N.paragraph : N.heading, is ? {} : { level })(state, dispatch);
  };

/** The plain text of a paragraph the caret ends, or null. */
function paragraphAtEnd(state: EditorState): { $from: ResolvedPos; text: string } | null {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type !== N.paragraph) return null;
  if ($from.parentOffset !== $from.parent.content.size) return null;
  const only = $from.parent.childCount === 1 ? $from.parent.firstChild! : null;
  if (!only?.isText || only.marks.length > 0) return null;
  return { $from, text: only.text! };
}

/** Enter after a line ```` ```lang ````: the paragraph becomes an empty code block. */
export const fenceOnEnter: Command = (state, dispatch) => {
  const at = paragraphAtEnd(state);
  const m = at && /^```([A-Za-z0-9_+#.-]*)\s*$/.exec(at.text);
  if (!at || !m) return false;
  const { $from } = at;
  if (!$from.node(-1).canReplaceWith($from.index(-1), $from.index(-1) + 1, N.code_block))
    return false;
  if (dispatch) {
    const tr = state.tr.replaceWith(
      $from.before(),
      $from.after(),
      N.code_block.create({ params: m[1] ?? "", markup: "```" }),
    );
    dispatch(tr.setSelection(TextSelection.create(tr.doc, $from.before() + 1)).scrollIntoView());
  }
  return true;
};

/** Enter after a line `| a | b |`: a table with that header and one empty row; the caret in its first cell. */
export const tableOnEnter: Command = (state, dispatch) => {
  const at = paragraphAtEnd(state);
  const m = at && /^\s*\|(.+)\|\s*$/.exec(at.text);
  if (!at || !m) return false;
  const names = m[1]!.split("|").map((s) => s.trim());
  if (names.every((n) => n === "")) return false;
  const { $from } = at;
  if (!$from.node(-1).canReplaceWith($from.index(-1), $from.index(-1) + 1, N.table)) return false;
  if (dispatch) {
    const header = N.table_row.create(
      null,
      names.map((n) => N.table_header.create(null, n ? schema.text(n) : null)),
    );
    const body = N.table_row.create(
      null,
      names.map(() => N.table_cell.create()),
    );
    const from = $from.before();
    const tr = state.tr.replaceWith(from, $from.after(), N.table.create(null, [header, body]));
    // table, row, cell: three steps into the second row.
    dispatch(
      tr
        .setSelection(TextSelection.create(tr.doc, from + 1 + header.nodeSize + 2))
        .scrollIntoView(),
    );
  }
  return true;
};

const isCell = (t: NodeType) => t === N.table_cell || t === N.table_header;

/** The table around the caret: its position and node, and the caret's row and column. */
function tableAt(
  state: EditorState,
): { pos: number; table: PMNode; row: number; col: number } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 2; d--) {
    if (isCell($from.node(d).type))
      return {
        pos: $from.before(d - 2),
        table: $from.node(d - 2),
        row: $from.index(d - 2),
        col: $from.index(d - 1),
      };
  }
  return null;
}

/** The position inside cell (row, col) of the table at `pos` (at the end of its text). */
function cellEnd(doc: PMNode, pos: number, row: number, col: number): number {
  const table = doc.nodeAt(pos)!;
  let p = pos + 1;
  for (let r = 0; r < row; r++) p += table.child(r).nodeSize;
  const tr = table.child(row);
  p += 1;
  for (let c = 0; c < col; c++) p += tr.child(c).nodeSize;
  return p + 1 + tr.child(col).content.size;
}

/** A row of empty cells for the table, aligned as its header. */
const emptyRow = (table: PMNode) => {
  const cells: PMNode[] = [];
  table.firstChild!.forEach((c) => cells.push(N.table_cell.create({ align: c.attrs.align })));
  return N.table_row.create(null, cells);
};

function addRow(state: EditorState, pos: number, table: PMNode, col: number): Transaction {
  const end = pos + table.nodeSize - 1;
  const tr = state.tr.insert(end, emptyRow(table));
  return tr.setSelection(TextSelection.create(tr.doc, cellEnd(tr.doc, pos, table.childCount, col)));
}

/** Tab / Shift+Tab: the next / previous cell; Tab in the last cell adds a row. */
export const goCell =
  (dir: 1 | -1): Command =>
  (state, dispatch) => {
    const at = tableAt(state);
    if (!at) return false;
    const { pos, table, row, col } = at;
    const width = table.child(row).childCount;
    let r = row;
    let c = col + dir;
    if (c >= width) {
      r++;
      c = 0;
    } else if (c < 0) {
      r--;
      c = (table.maybeChild(r)?.childCount ?? 1) - 1;
    }
    if (r < 0) return true;
    if (dispatch) {
      if (r >= table.childCount) dispatch(addRow(state, pos, table, 0).scrollIntoView());
      else
        dispatch(
          state.tr
            .setSelection(TextSelection.create(state.doc, cellEnd(state.doc, pos, r, c)))
            .scrollIntoView(),
        );
    }
    return true;
  };

/** Enter in a table: the cell below; in the last row a new row, or out of the table when that row is empty. */
export const cellEnter: Command = (state, dispatch) => {
  const at = tableAt(state);
  if (!at) return false;
  const { pos, table, row, col } = at;
  if (!dispatch) return true;
  if (row + 1 < table.childCount) {
    const c = Math.min(col, table.child(row + 1).childCount - 1);
    dispatch(
      state.tr
        .setSelection(TextSelection.create(state.doc, cellEnd(state.doc, pos, row + 1, c)))
        .scrollIntoView(),
    );
    return true;
  }
  const last = table.child(row);
  if (row > 0 && last.textContent === "" && last.childCount > 0) {
    // An empty last row: it goes, and a paragraph after the table takes the caret.
    const rowPos = pos + table.nodeSize - 1 - last.nodeSize;
    let tr = state.tr.delete(rowPos, rowPos + last.nodeSize);
    const after = tr.mapping.map(pos + table.nodeSize);
    tr = tr.insert(after, N.paragraph.create());
    dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView());
    return true;
  }
  dispatch(addRow(state, pos, table, col).scrollIntoView());
  return true;
};

/** A line break cannot be written inside a table cell: Shift+Enter there does nothing. */
export const noBreakInCell: Command = (state) => tableAt(state) !== null;
