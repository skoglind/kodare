import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown/render";
import { markHiddenInHtml } from "./specialChars";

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
});

describe("joiners and the names", () => {
  it("joiners count only before ASCII or at the end", () => {
    for (const text of ["a\u200Db", "خ\u200C"])
      expect(markHiddenInHtml(text), JSON.stringify(text)).toContain("md-hidden-char");
    for (const text of ["\u{1F468}\u200D\u{1F469}", "م\u200Cخ", "\u200Cخ"])
      expect(markHiddenInHtml(text), JSON.stringify(text)).toBe(text);
  });
});
