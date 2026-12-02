// SEC-16 (T-INV-61): bidirectional and invisible characters shown in rendered Markdown — a project file, a pull
// request comment (rendered as text written by others), a decision's code preview — and in the editable preview.
import { EditorState as PMState } from "prosemirror-state";
import { EditorView as PMView } from "prosemirror-view";
import { describe, expect, it } from "vitest";
import { codeHtml } from "./decision/DecisionMarkdown";
import { renderMarkdown } from "./markdown/render";
import { hiddenCharMarks } from "./markdown/wysiwyg/hiddenChars";
import { parseSource } from "./markdown/wysiwyg/model";
import { codeOf, describeHidden, findHidden, markHiddenInHtml } from "./specialChars";

const RLO = "\u202E";
const ZWSP = "\u200B";
const HIDDEN = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;

describe("markHiddenInHtml", () => {
  it("replaces the characters in text with named badges and cleans titles", () => {
    const html = markHiddenInHtml(`<p title="a${RLO}b">x${RLO}y${ZWSP}z</p>`);
    expect(html).not.toMatch(HIDDEN);
    const p = new DOMParser().parseFromString(html, "text/html").querySelector("p")!;
    expect(p.title).toBe("a\uFFFDb");
    const badges = [...p.querySelectorAll<HTMLElement>(".md-hidden-char")];
    expect(badges.map((b) => [b.textContent, b.title])).toEqual([
      ["U+202E", "Hidden character: right-to-left override (U+202E)"],
      ["U+200B", "Hidden character: zero width space (U+200B)"],
    ]);
    expect(p.textContent).toBe("xU+202EyU+200Bz");
  });

  it("returns HTML without any unchanged", () => {
    const html = "<p>plain &amp; <em>simple</em></p>";
    expect(markHiddenInHtml(html)).toBe(html);
  });
});

describe("rendered Markdown", () => {
  it("a pull request comment carrying U+202E and U+200B shows them as badges", () => {
    const comment = `Looks fine: \`access${ZWSP}Level\` and "admin${RLO} // check"\n\n\`\`\`js\nif (a${RLO}) {}\n\`\`\`\n`;
    const out = renderMarkdown(comment, null, { diagrams: false });
    expect(out.html).not.toMatch(HIDDEN);
    const doc = new DOMParser().parseFromString(out.html, "text/html");
    expect([...doc.querySelectorAll(".md-hidden-char")].map((b) => b.textContent)).toEqual([
      "U+200B",
      "U+202E",
      "U+202E",
    ]);
  });

  it("heading text in the outline shows a replacement character", () => {
    const out = renderMarkdown(`# Read${RLO}me\n`, "a.md");
    expect(out.headings[0]!.text).toBe("Read\uFFFDme");
  });

  it("a decision's code preview marks them too", () => {
    expect(codeHtml(`x = "${RLO}"`, "python")).toContain('class="md-hidden-char"');
  });
});

describe("the editable preview", () => {
  it("keeps the characters but wraps each in an isolating, named mark", () => {
    const doc = parseSource(`Hello${RLO} world${ZWSP}\n`).doc;
    const state = PMState.create({ doc, plugins: [hiddenCharMarks] });
    const host = document.createElement("div");
    const view = new PMView(host, { state });
    try {
      const marks = [...host.querySelectorAll<HTMLElement>(".md-hidden-mark")];
      expect(marks.map((m) => [m.textContent, m.dataset.hidden, m.title])).toEqual([
        [RLO, "U+202E", "Hidden character: right-to-left override (U+202E)"],
        [ZWSP, "U+200B", "Hidden character: zero width space (U+200B)"],
      ]);
      // Typing keeps them marked.
      view.dispatch(view.state.tr.insertText(`${RLO}`, 1));
      expect(host.querySelectorAll(".md-hidden-mark")).toHaveLength(3);
    } finally {
      view.destroy();
    }
  });
});

describe("findHidden and the names", () => {
  it("joiners count only before ASCII or at the end", () => {
    expect(findHidden("a\u200Db").map((h) => h.code)).toEqual([0x200d]);
    expect(findHidden("\u{1F468}\u200D\u{1F469}")).toEqual([]);
    expect(findHidden("م\u200Cخ")).toEqual([]);
    expect(findHidden("\u200Cخ")).toEqual([]);
    expect(findHidden("خ\u200C")).toHaveLength(1);
  });

  it("names a character and its code", () => {
    expect(codeOf(0xfeff)).toBe("U+FEFF");
    expect(describeHidden(0x2067)).toBe("Hidden character: right-to-left isolate (U+2067)");
    expect(describeHidden(0x1)).toBe("Hidden character U+0001");
  });
});
