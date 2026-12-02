// T-CHG-10 — the editable preview's keys (AC-CHG10-02) and read-only raw blocks (AC-CHG10-03, F-M13-R-02).
import { describe, expect, it } from "vitest";
import { baseKeymap, chainCommands } from "prosemirror-commands";
import { history } from "prosemirror-history";
import type { Node as PMNode } from "prosemirror-model";
import {
  EditorState,
  NodeSelection,
  TextSelection,
  type Command,
  type Transaction,
} from "prosemirror-state";
import { KEYS, protectRaw } from "./editing";
import { parseSource, serializeDoc } from "./model";

/** An editor state over `src` with the caret at `at` (a function of the doc), and a way to press keys. */
function editor(src: string, at: (doc: PMNode) => number | [number, number]) {
  const parsed = parseSource(src);
  let state = EditorState.create({ doc: parsed.doc, plugins: [protectRaw, history()] });
  const pos = at(state.doc);
  const [from, to] = Array.isArray(pos) ? pos : [pos, pos];
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  const run = (cmd: Command) => {
    cmd(state, (tr: Transaction) => {
      state = state.apply(tr);
    });
  };
  const press = (key: string) =>
    run(chainCommands(...[KEYS[key], baseKeymap[key]].filter((c): c is Command => !!c)));
  return {
    press,
    run,
    get state() {
      return state;
    },
    text: () => serializeDoc(state.doc, parsed),
  };
}

/** Position at the start (`0`) or end (`1`) of the text of top-level block `n`. */
const inBlock =
  (n: number, end = false) =>
  (doc: PMNode) => {
    let offset = 0;
    doc.forEach((_c, o, i) => {
      if (i === n) offset = o;
    });
    let pos = -1;
    doc.nodesBetween(offset, offset + doc.child(n).nodeSize, (c, p) => {
      if (c.isTextblock && (pos < 0 || end)) pos = p + 1 + (end ? c.content.size : 0);
      return pos < 0 || end;
    });
    return pos;
  };

const HTML_BLOCK = "Before\n\n<details>\n<summary>More</summary>\n</details>\n\nAfter para\n";
const MERMAID = "Intro\n\n```mermaid\ngraph TD; A-->B\n```\n\nOutro\n";

describe("raw blocks stay as written (F-M13-R-02)", () => {
  it("Backspace after an HTML block selects it; pressing again removes nothing", () => {
    const e = editor(HTML_BLOCK, inBlock(2));
    e.press("Backspace");
    expect(e.state.selection).toBeInstanceOf(NodeSelection);
    expect((e.state.selection as NodeSelection).node.type.name).toBe("raw");
    e.press("Backspace");
    e.press("Delete");
    expect(e.text()).toBe(HTML_BLOCK);
  });

  it("Delete before a Mermaid diagram selects it and removes nothing", () => {
    const e = editor(MERMAID, inBlock(0, true));
    e.press("Delete");
    expect(e.state.selection).toBeInstanceOf(NodeSelection);
    e.press("Delete");
    expect(e.text()).toBe(MERMAID);
  });

  it("typing over a selection across a raw block is refused", () => {
    const e = editor(HTML_BLOCK, (doc) => [inBlock(0)(doc), inBlock(2, true)(doc)]);
    e.run((state, dispatch) => {
      dispatch?.(state.tr.insertText("x"));
      return true;
    });
    expect(e.text()).toBe(HTML_BLOCK);
  });

  it("the paragraphs around it still change (the browser deletes characters itself)", () => {
    const e = editor(HTML_BLOCK, inBlock(2, true));
    e.run((state, dispatch) => {
      dispatch?.(state.tr.delete(state.selection.from - 1, state.selection.from));
      return true;
    });
    expect(e.text()).toBe(HTML_BLOCK.replace("After para", "After par"));
  });
});

describe("keys (AC-CHG10-02)", () => {
  it("Mod-b / Mod-i / Mod-e mark the selection", () => {
    for (const [key, out] of [
      ["Mod-b", "**one** two\n"],
      ["Mod-i", "*one* two\n"],
      ["Mod-e", "`one` two\n"],
    ] as const) {
      const e = editor("one two\n", (doc) => [1, 1 + 3 + 0 * doc.nodeSize]);
      e.press(key);
      expect(e.text()).toBe(out);
    }
  });

  it("Enter in a list item makes a new item; Tab nests it; Shift-Tab lifts it", () => {
    const e = editor("- a\n- b\n", inBlock(0, true)); // the end of "b"
    e.press("Enter");
    e.run((state, dispatch) => {
      dispatch?.(state.tr.insertText("c"));
      return true;
    });
    expect(e.text()).toBe("- a\n- b\n- c\n");
    e.press("Tab");
    expect(e.text()).toBe("- a\n- b\n  - c\n");
    e.press("Shift-Tab");
    expect(e.text()).toBe("- a\n- b\n- c\n");
  });

  it("Mod-z undoes the last change", () => {
    const e = editor("one\n", inBlock(0, true));
    e.run((state, dispatch) => {
      dispatch?.(state.tr.insertText("!"));
      return true;
    });
    expect(e.text()).toBe("one!\n");
    e.press("Mod-z");
    expect(e.text()).toBe("one\n");
  });
});
