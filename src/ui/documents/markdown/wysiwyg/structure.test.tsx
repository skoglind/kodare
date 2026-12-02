// T-INV-66 (DOC-20): creating headings, lists, quotes, code, tasks, links and tables in the editable preview; the
// Markdown written for them reads back as the same blocks.
import { afterEach, describe, expect, it } from "vitest";
import { baseKeymap, chainCommands } from "prosemirror-commands";
import { history } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { EditorState, TextSelection, type Command } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { KEYS, protectRaw } from "./editing";
import { parseSource, serializeDoc } from "./model";
import { structureRules } from "./structure";

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
});

/** An editor over `src` with the caret at the end of the document's last text block. */
function editor(src: string) {
  const parsed = parseSource(src);
  let state = EditorState.create({
    doc: parsed.doc,
    plugins: [protectRaw, structureRules, history(), keymap(KEYS), keymap(baseKeymap)],
  });
  state = state.apply(state.tr.setSelection(TextSelection.atEnd(state.doc)));
  view = new EditorView(document.createElement("div"), { state });
  const v = view;
  return {
    view: v,
    /** Types `text` a character at a time, through the input rules as a keyboard would. */
    type(text: string) {
      for (const ch of text) {
        const { from, to } = v.state.selection;
        const handled = v.someProp("handleTextInput", (f) => f(v, from, to, ch, () => v.state.tr));
        if (!handled) v.dispatch(v.state.tr.insertText(ch, from, to));
      }
    },
    press(key: string) {
      const cmd = chainCommands(...[KEYS[key], baseKeymap[key]].filter((c): c is Command => !!c));
      cmd(v.state, v.dispatch, v);
    },
    text: () => serializeDoc(v.state.doc, parsed),
    types: () => {
      const out: string[] = [];
      v.state.doc.forEach((n) => out.push(n.type.name));
      return out;
    },
  };
}

describe("Markdown shorthands become blocks (DOC-20)", () => {
  it.each([
    ["# ", "heading", "# Title"],
    ["### ", "heading", "### Title"],
    ["- ", "bullet_list", "- Title"],
    ["* ", "bullet_list", "* Title"],
    ["1. ", "ordered_list", "1. Title"],
    ["3) ", "ordered_list", "3) Title"],
    ["> ", "blockquote", "> Title"],
  ])("%j then text", (shorthand, type, written) => {
    const e = editor("Intro\n\n");
    e.press("Enter");
    e.type(`${shorthand}Title`);
    expect(e.types()).toEqual(["paragraph", type]);
    expect(e.text()).toBe(`Intro\n\n${written}\n`);
  });

  it("a fence with a language and Space, or Enter after it, starts a code block", () => {
    const e = editor("Intro\n");
    e.press("Enter");
    e.type("```ts ");
    e.type("let a");
    expect(e.text()).toBe("Intro\n\n```ts\nlet a\n```\n");
    const f = editor("Intro\n");
    f.press("Enter");
    f.type("```");
    f.press("Enter");
    f.type("x");
    expect(f.text()).toBe("Intro\n\n```\nx\n```\n");
  });

  it("`[ ] ` / `[x] ` at the start of a list item make a task", () => {
    const e = editor("- a\n");
    e.press("Enter");
    e.type("[ ] open");
    e.press("Enter");
    e.type("[x] done");
    expect(e.text()).toBe("- a\n- [ ] open\n- [x] done\n");
  });

  it("[text](url) becomes a link; an unsafe one stays text", () => {
    const e = editor("Intro\n");
    e.type(" [site](https://e.com)");
    expect(e.view.dom.querySelector("a")?.getAttribute("href")).toBe("https://e.com");
    expect(e.text()).toBe("Intro [site](https://e.com)\n");
    const f = editor("Intro\n");
    f.type(" [x](javascript:alert)");
    expect(f.view.dom.querySelector("a")).toBeNull();
  });

  it("[^label] becomes a footnote reference", () => {
    const e = editor("Text\n\n[^a]: Note.\n");
    e.view.dispatch(e.view.state.tr.setSelection(TextSelection.create(e.view.state.doc, 5)));
    e.type("[^a]");
    expect(e.view.dom.querySelector("sup.footnote-ref")?.textContent).toBe("a");
    expect(e.text()).toBe("Text[^a]\n\n[^a]: Note.\n");
  });

  it("Backspace right after a shorthand undoes it", () => {
    const e = editor("Intro\n");
    e.press("Enter");
    e.type("# ");
    expect(e.types()).toEqual(["paragraph", "heading"]);
    e.press("Backspace");
    expect(e.types()).toEqual(["paragraph", "paragraph"]);
  });

  it("Ctrl+Alt+<n> makes a heading of that level, again a paragraph", () => {
    const e = editor("Intro\n");
    e.press("Mod-Alt-2");
    expect(e.text()).toBe("## Intro\n");
    e.press("Mod-Alt-2");
    expect(e.text()).toBe("Intro\n");
  });

  it("shorthands are literal inside code", () => {
    const e = editor("```\nx\n```\n");
    e.type("\n# not");
    expect(e.types()).toEqual(["code_block"]);
  });
});

describe("tables (T-INV-66)", () => {
  it("a header line and Enter make a table; Tab, Enter and an empty last row", () => {
    const e = editor("Intro\n");
    e.press("Enter");
    e.type("| Name | Value |");
    e.press("Enter");
    expect(e.types()).toEqual(["paragraph", "table"]);
    e.type("a");
    e.press("Tab");
    e.type("1");
    e.press("Tab"); // the last cell: a new row
    e.type("b");
    e.press("Tab");
    e.type("2");
    e.press("Enter"); // the last row: another row
    e.press("Enter"); // empty: out of the table
    e.type("After");
    expect(e.text()).toBe(
      "Intro\n\n| Name | Value |\n| ---- | ----- |\n| a    | 1     |\n| b    | 2     |\n\nAfter\n",
    );
    expect(parseSource(e.text()).doc.child(1).type.name).toBe("table");
  });

  it("Shift+Tab goes back; Shift+Enter writes no line break into a cell", () => {
    const e = editor("| a | b |\n|---|---|\n| 1 | 2 |\n");
    e.press("Shift-Tab");
    e.type("X");
    e.press("Shift-Enter");
    expect(e.text()).toBe("| a | b |\n|---|---|\n| 1X | 2 |\n");
  });

  it("an edited table keeps how it was written: tight, spaced or padded, its delimiter row and alignment", () => {
    for (const [src, edited] of [
      ["|a|b|\n|-|-|\n|1|2|\n", "|a|b|\n|-|-|\n|1|2X|\n"],
      ["| a | b |\n|:-|--:|\n| 1 | 2 |\n", "| a | b |\n|:-|--:|\n| 1 | 2X |\n"],
      [
        "| a   | b    |\n| --- | :--: |\n| 1   | 2    |\n",
        "| a   |  b   |\n| --- | :--: |\n| 1   |  2X  |\n",
      ],
    ]) {
      const e = editor(src!);
      e.type("X");
      expect(e.text()).toBe(edited);
    }
  });

  it("a pipe typed into a cell (here into its code span) is escaped", () => {
    const e = editor("| a |\n|---|\n| `x` |\n");
    e.type("|y");
    expect(e.text()).toBe("| a |\n|---|\n| `x\\|y` |\n");
    expect(parseSource(e.text()).doc.textContent).toBe("ax|y");
  });
});
