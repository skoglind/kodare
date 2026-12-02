// AC-M3-20, -21, -22 — Markdown rendering and its safety (jsdom DOM assertions).
import { describe, expect, it } from "vitest";
import { HTML_SUBSET } from "./htmlSubset";
import { renderMarkdown, sanitizeForPage, sanitizeHtml, sanitizeSvg, slugger } from "./render";

const dom = (html: string) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d;
};
const render = (md: string, path = "docs/a.md") => {
  const r = renderMarkdown(md, path);
  return { ...r, el: dom(r.html) };
};

describe("Markdown safety (AC-M3-21)", () => {
  it("raw HTML outside the subset produces no elements; allowed tags lose their other attributes", () => {
    const { el } = render(
      '<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n<iframe src="https://e.com"></iframe>\n\n<div onclick="x()">d</div>',
    );
    expect(el.querySelector("script, iframe, [onerror], [onclick]")).toBeNull();
    // `img` is in the subset (DEC-000015): a project path, filled in later, without its handler.
    const imgs = [...el.querySelectorAll("img")];
    expect(imgs.map((i) => [i.getAttribute("data-src-path"), i.getAttribute("src")])).toEqual([
      ["docs/x", null],
    ]);
    expect(el.textContent).toContain("<script>alert(1)</script>"); // shown as text
    expect(el.textContent).toContain('<iframe src="https://e.com"></iframe>');
  });

  it("javascript: and other schemes produce no href", () => {
    const { el } = render(
      "[x](javascript:alert(1)) [y](JAVASCRIPT:alert(1)) [f](file:///etc/passwd) [d](data:text/html,x)",
    );
    for (const a of el.querySelectorAll("a")) {
      expect(a.getAttribute("href") ?? "").not.toMatch(/^(javascript|file|data):/i);
    }
  });

  it("keeps http(s), mailto, anchors and relative links", () => {
    const { el } = render("[w](https://e.com) [m](mailto:a@b.c) [h](#top) [r](other.md)");
    expect([...el.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
      "https://e.com",
      "mailto:a@b.c",
      "#top",
      "other.md",
    ]);
  });

  it("a remote image creates no request: a placeholder with the URL", () => {
    const { el } = render("![](https://example.com/a.png)");
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector(".md-remote-image")?.textContent).toContain(
      "https://example.com/a.png",
    );
  });

  it("a relative image becomes a project path, filled in later; no src yet", () => {
    const { el } = render("![logo](img/logo.png) ![up](../x.png) ![out](../../x.png)");
    const imgs = el.querySelectorAll("img");
    expect([...imgs].map((i) => [i.getAttribute("data-src-path"), i.getAttribute("src")])).toEqual([
      ["docs/img/logo.png", null],
      ["x.png", null],
    ]);
    expect(el.querySelector(".md-blocked-image")?.textContent).toBe("[image: out]");
  });

  it("no style attributes, forms or unknown tags survive", () => {
    const { el } = render("text <b style='x'>b</b> <form><input type=text></form>");
    expect(el.querySelector("[style], form, input[type=text]")).toBeNull();
  });
});

describe("the sanitizer's own filters (F-M3-T-09)", () => {
  it("keeps only http(s) and mailto links and data: images, whatever reaches it", () => {
    const html = sanitizeHtml(
      '<a href="tel:123">t</a><a href="ftp://x">f</a><a href="sms:1">s</a><a href="https://e.com">h</a>' +
        '<a href="mailto:a@b.c">m</a><a href="rel/x.md">r</a>' +
        '<img src="https://e.com/x.png"><img src="data:image/png;base64,AA=="><img src="data:image/svg+xml,x">',
    );
    const el = document.createElement("div");
    el.innerHTML = html;
    expect([...el.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
      null,
      null,
      null,
      "https://e.com",
      "mailto:a@b.c",
      "rel/x.md",
    ]);
    expect([...el.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual([
      null,
      "data:image/png;base64,AA==",
      null,
    ]);
  });
});

describe("GFM, code and outline (AC-M3-20)", () => {
  it("renders tables and task lists", () => {
    const { el } = render("| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] open\n- plain");
    expect(el.querySelectorAll("table td")).toHaveLength(2);
    const boxes = el.querySelectorAll<HTMLInputElement>(
      "li.task-list-item input[type=checkbox][disabled]",
    );
    expect([...boxes].map((b) => b.checked)).toEqual([true, false]);
    expect(el.querySelectorAll("li")[0]!.textContent).toBe(" done");
  });

  it("task checkboxes of an editable document name their source line instead of being disabled", () => {
    const html = renderMarkdown("# T\n\n- [x] done\n- [ ] open\n", "a.md", { tasks: true }).html;
    const el = document.createElement("div");
    el.innerHTML = html;
    const boxes = [...el.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes.map((b) => [b.disabled, b.dataset.taskLine, b.checked])).toEqual([
      [false, "2", true],
      [false, "3", false],
    ]);
  });

  it("highlights fenced code by language and leaves unknown languages plain", () => {
    const { el } = render("```rust\nfn main() {}\n```\n\n```text\nfn x\n```");
    const [rust, text] = el.querySelectorAll("pre.md-code code");
    expect(rust!.className).toBe("language-rust");
    expect(rust!.querySelectorAll("span[class^='tok-']").length).toBeGreaterThan(0);
    expect(text!.querySelectorAll("span")).toHaveLength(0);
  });

  it("a fence whose grammar loads on first use is plain until it arrives, then highlighted (T-INV-62)", async () => {
    const md = '```golang\npackage main\n```\n\n```html\n<p class="a">b</p>\n```';
    const first = render(md);
    const [go, html] = first.el.querySelectorAll("pre.md-code code");
    expect(go!.querySelectorAll("span")).toHaveLength(0);
    // HTML is bundled: highlighted at once, tags and attributes included.
    expect(html!.querySelector(".tok-tagName")?.textContent).toBe("p");
    expect(html!.querySelector(".tok-attributeName")?.textContent).toBe("class");
    expect(first.pending).toBeInstanceOf(Promise);
    await first.pending;
    const again = render(md);
    expect(again.pending).toBeUndefined();
    const keyword = again.el.querySelector("pre.md-code code.language-golang .tok-keyword");
    expect(keyword?.textContent).toBe("package");
  });

  it("collects headings with unique ids; mermaid fences become placeholders", () => {
    const r = render("# Intro\n\n## Usage\n\n## Usage\n\n```mermaid\ngraph TD; A-->B\n```");
    expect(r.headings).toEqual([
      { level: 1, text: "Intro", id: "intro" },
      { level: 2, text: "Usage", id: "usage" },
      { level: 2, text: "Usage", id: "usage-1" },
    ]);
    expect(r.el.querySelector("h2#usage-1")).not.toBeNull();
    expect(r.mermaid).toEqual(["graph TD; A-->B\n"]);
    expect(r.el.querySelector(".md-mermaid[data-mermaid-index='0']")).not.toBeNull();
  });

  it("slugs keep letters and digits of any script", () => {
    const s = slugger();
    expect(s("Åtgärder & Ändringar 2")).toBe("åtgärder-ändringar-2");
    expect(s("!!!")).toBe("section");
  });

  it("blocks carry their 0-based source line for the scroll position (F-T-M3-13-02)", () => {
    const r = render("# A\n\ntext\n\n- one\n- two\n\n```js\nx\n```\n");
    const lines = [...r.el.querySelectorAll<HTMLElement>("[data-line]")].map(
      (e) => `${e.localName}:${e.dataset.line}`,
    );
    expect(lines).toEqual(["h1:0", "p:2", "ul:4", "li:4", "li:5", "pre:7"]);
  });

  it("slugs never repeat an id (F-T-M3-09-08)", () => {
    const s = slugger();
    expect([s("a"), s("a"), s("a-1"), s("a")]).toEqual(["a", "a-1", "a-1-1", "a-2"]);
  });

  it("headings named like document properties keep their ids (F-T-M3-09-04)", () => {
    const r = render("# Cookie\n\n## Images\n\n## Forms\n\n## Location");
    expect([...r.el.querySelectorAll("h1, h2")].map((h) => h.id)).toEqual([
      "cookie",
      "images",
      "forms",
      "location",
    ]);
  });

  it("GFM autolinks become links with the same filters (F-T-M3-09-12)", () => {
    const r = render("See www.example.com and https://example.org/x.");
    expect([...r.el.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
      "http://www.example.com",
      "https://example.org/x",
    ]);
  });
});

describe("Mermaid output (AC-M3-22)", () => {
  it("keeps the drawing, drops scripts, handlers, links and HTML labels", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><style>.n{fill:red}</style>
      <g class="node" onclick="alert(1)"><rect width="10" height="10"/><text>A</text></g>
      <script>alert(1)</script>
      <a href="javascript:alert(1)"><text>link</text></a>
      <a xlink:href="javascript:alert(2)"><text>x</text></a>
      <foreignObject><div onmouseover="x()">html label</div></foreignObject>
      <image href="javascript:alert(3)"/>
    </svg>`;
    const out = dom(sanitizeSvg(svg));
    expect(out.querySelector("rect, text")).not.toBeNull();
    expect(out.querySelector("script, foreignObject, a")).toBeNull();
    expect(out.innerHTML).not.toMatch(/onclick|onmouseover|javascript:/i);
  });
});

describe("Diagrams off for text written by others (SEC-02)", () => {
  it("a `mermaid` fence is code, not a diagram placeholder", () => {
    const r = renderMarkdown("```mermaid\ngraph TD;A-->B\n```\n", null, { diagrams: false });
    const el = dom(r.html);
    expect(r.mermaid).toEqual([]);
    expect(el.querySelector(".md-mermaid")).toBeNull();
    expect(el.querySelector("pre.md-code code.language-mermaid")).toHaveTextContent(
      "graph TD;A-->B",
    );
  });
});

describe("The main-document profile (BL-06)", () => {
  const CLOBBER =
    '<p><a id="cookie" name="getElementById" href="#x" class="documents__note md-code tok-keyword">a</a>' +
    '<img name="body" id="defaultView" alt="i"><span id="location" class="titlebar app">s</span>' +
    '<code class="language-rust x-language-rust">c</code></p>';

  it("the shadow-root profile keeps ids and foreign classes (safe only in a shadow root)", () => {
    const el = dom(sanitizeHtml(CLOBBER));
    expect(el.querySelector("#location")).not.toBeNull();
    expect(el.querySelector(".documents__note")).not.toBeNull();
  });

  it("keeps no id or name, so nothing clobbers `document` or `window`", () => {
    const el = dom(sanitizeForPage(CLOBBER));
    expect(el.querySelector("[id], [name]")).toBeNull();
    expect(el.querySelector("a")).toHaveTextContent("a");
    expect(el.querySelector("img")?.getAttribute("alt")).toBe("i");
  });

  it("keeps only the preview's own classes", () => {
    const el = dom(sanitizeForPage(CLOBBER));
    expect(el.querySelector("a")?.className).toBe("md-code tok-keyword");
    expect(el.querySelector("span")?.hasAttribute("class")).toBe(false);
    expect(el.querySelector("code")?.className).toBe("language-rust");
  });

  it("renders a document for the page without heading ids, with its own classes", () => {
    const source = "# Cookie\n\n- [x] t\n\n```js\nlet a\n```\n\n```mermaid\ngraph TD;A\n```\n";
    const el = dom(renderMarkdown(source, "a.md", { page: true }).html);
    expect(el.querySelector("[id]")).toBeNull();
    expect(el.querySelector("li.task-list-item")).not.toBeNull();
    expect(el.querySelector("pre.md-code code.language-js .tok-keyword")).not.toBeNull();
    expect(el.querySelector(".md-mermaid[data-mermaid-index='0']")).not.toBeNull();
  });

  it("leaves the shadow-root profile as it was after it ran", () => {
    sanitizeForPage(CLOBBER);
    expect(dom(sanitizeHtml(CLOBBER)).querySelector(".documents__note")).not.toBeNull();
  });
});

describe("the HTML subset (T-INV-66, DEC-000015 `md_html`)", () => {
  /** The shadow-root and the main-document profile. */
  const both = (md: string) => [
    dom(renderMarkdown(md, "docs/a.md").html),
    dom(renderMarkdown(md, "docs/a.md", { page: true }).html),
  ];

  it("allows exactly the answered tags", () => {
    expect(Object.keys(HTML_SUBSET).sort()).toEqual(
      ["br", "details", "div", "h1", "h2", "h3", "h4", "h5", "h6"]
        .concat(["img", "kbd", "p", "sub", "summary", "sup"])
        .sort(),
    );
  });

  it.each([
    ["br", "a<br>b<br/>c", "br", 2],
    ["kbd", "Press <kbd>Ctrl</kbd>+<kbd>S</kbd>", "kbd", 2],
    ["sub", "H<sub>2</sub>O", "sub", 1],
    ["sup", "x<sup>2</sup>", "sup", 1],
    [
      "details / summary",
      "<details>\n<summary>More</summary>\n\nHidden *text*\n\n</details>",
      "details > summary",
      1,
    ],
    ["p align", '<p align="center">\nCentred\n</p>', "p[align='center']", 1],
    ["div align", '<div align="right">\n\n# Title\n\n</div>', "div[align='right'] > h1", 1],
    ["h1 align", '<h1 align="center">Kodare</h1>', "h1[align='center']", 1],
    [
      "img with a project path",
      '<img src="../img/logo.png" alt="Logo" align="right">',
      "img[data-src-path='img/logo.png'][alt='Logo'][align='right']",
      1,
    ],
  ])("%s renders as HTML", (_name, md, selector, count) => {
    for (const el of both(md)) expect(el.querySelectorAll(selector)).toHaveLength(count);
  });

  it("details keeps `open`; Markdown inside it is still Markdown", () => {
    const [el] = both("<details open>\n<summary>S</summary>\n\nBody **b**\n\n</details>");
    expect(el!.querySelector("details")?.hasAttribute("open")).toBe(true);
    expect(el!.querySelector("details strong")).toHaveTextContent("b");
  });

  it("drops every attribute outside the subset, whatever the tag", () => {
    const md =
      '<p align="center" style="color:red" class="titlebar" id="x" onclick="a()" title="t">p</p>\n\n' +
      '<img src="a.png" width="10" height="10" style="x" onload="a()" srcset="b.png 2x" class="c" title="t">\n\n' +
      '<kbd class="k" style="x">K</kbd> <details ontoggle="a()" class="d"><summary onclick="a()">S</summary></details>';
    const allowed = ["align", "alt", "data-src-path", "open", "data-line"];
    for (const el of both(md)) {
      const nodes = el.querySelectorAll("p[align], img, kbd, details, summary");
      expect(nodes.length).toBe(5);
      for (const node of nodes) {
        const names = [...node.attributes].map((a) => a.name);
        expect(
          names.filter((n) => !allowed.includes(n)),
          node.outerHTML,
        ).toEqual([]);
      }
    }
  });

  it("align only as a direction", () => {
    const [el] = both(
      '<p align="javascript:x">a</p>\n\n<div align="CENTER">b</div>\n\n<p align="">c</p>',
    );
    expect([...el!.querySelectorAll("p, div")].map((e) => e.getAttribute("align"))).toEqual([
      null,
      "center",
      null,
    ]);
  });

  it("the sanitizer itself drops an align that is not a direction", () => {
    const el = dom(sanitizeHtml('<p align="middle">a</p><p align="left">b</p>'));
    expect([...el.querySelectorAll("p")].map((p) => p.getAttribute("align"))).toEqual([
      null,
      "left",
    ]);
  });

  it("img: only a project path is read; remote images are never requested, others are notes", () => {
    const md = [
      '<img src="https://e.com/a.png" alt="r">',
      '<img src="//e.com/a.png">',
      '<img src="data:image/png;base64,AA==" alt="d">',
      '<img src="javascript:alert(1)" alt="j">',
      '<img src="file:///etc/passwd" alt="f">',
      '<img src="../../out.png" alt="o">',
      '<img alt="none">',
    ].join("\n\n");
    for (const el of both(md)) {
      expect(el.querySelectorAll("img")).toHaveLength(0);
      expect([...el.querySelectorAll(".md-remote-image")].map((e) => e.textContent)).toEqual([
        "Remote image not loaded: https://e.com/a.png",
        "Remote image not loaded: //e.com/a.png",
      ]);
      expect([...el.querySelectorAll(".md-blocked-image")].map((e) => e.textContent)).toEqual([
        "[image: d]",
        "[image: j]",
        "[image: f]",
        "[image: o]",
        "[image: none]",
      ]);
    }
  });

  const REFUSED =
    "script, style, iframe, object, embed, form, input, button, a, svg, math, table, span, " +
    "picture, source, video, base, meta, link, template, textarea";

  it.each([
    ["script", "<script>alert(1)</script>"],
    ["style", "<style>body{display:none}</style>"],
    ["iframe", '<iframe src="https://e.com"></iframe>'],
    ["object", '<object data="x.swf"></object>'],
    ["embed", '<embed src="x">'],
    ["form / input", '<form action="https://e.com"><input name="a"><button>Go</button></form>'],
    ["a", '<a href="https://e.com">link</a>'],
    ["svg", '<svg onload="alert(1)"><circle r="1"/></svg>'],
    ["math", "<math><mi>x</mi></math>"],
    ["table", "<table><tr><td>a</td></tr></table>"],
    ["span style", '<span style="position:fixed">x</span>'],
    ["picture / source", '<picture><source srcset="a.png"></picture>'],
    ["video", '<video src="a.mp4" autoplay></video>'],
    ["base", '<base href="https://e.com/">'],
    ["meta", '<meta http-equiv="refresh" content="0">'],
    ["link", '<link rel="stylesheet" href="x.css">'],
    ["template", "<template><img src=x onerror=alert(1)></template>"],
    ["textarea", "<textarea><img src=x onerror=alert(1)></textarea>"],
  ])("%s is refused and shows as text, as a block and inline", (name, md) => {
    for (const src of [md, `Text ${md} more`]) {
      for (const el of both(src)) {
        expect(el.querySelector(REFUSED), `${name}: ${src}`).toBeNull();
        expect(el.querySelector("[onerror], [onload], [onclick], [style], [srcset]")).toBeNull();
        expect(el.textContent).toContain(md.slice(0, md.indexOf(">") + 1));
      }
    }
  });

  it("an allowed tag cannot smuggle an attribute through odd syntax", () => {
    for (const md of [
      "<kbd/onclick=alert(1)>x</kbd>",
      '<kbd onclick="a()"/>x',
      "<KBD ONCLICK=a()>x</KBD>",
      '<img src="a.png"onerror="x">',
      "<img src=a.png alt='x' onerror='y'>",
      '<br onclick="x">',
      '<sub title="x" class="titlebar">2</sub>',
    ])
      for (const el of both(md)) {
        expect(
          el.querySelector("[onclick], [onerror], [title], [class='titlebar']"),
          md,
        ).toBeNull();
      }
  });

  it("entities in attribute values are read, then written escaped", () => {
    const [el] = both('<img src="a&amp;b.png" alt="&quot;x&quot; &lt;y&gt;">');
    const img = el!.querySelector("img");
    expect(img?.getAttribute("data-src-path")).toBe("docs/a&b.png");
    expect(img?.getAttribute("alt")).toBe('"x" <y>');
  });

  it("character references in text stay; comments are hidden; an unclosed comment shows as text", () => {
    const [el] = both(
      "<p>&copy; 2026 &amp; more</p>\n\n<!-- hidden -->\n\nseen <!-- inline --> too\n\n<!-- open",
    );
    expect(el!.textContent).toContain("© 2026 & more");
    expect(el!.textContent).not.toContain("hidden");
    expect(el!.textContent).not.toContain("inline");
    expect(el!.textContent).toContain("seen  too");
    expect(el!.textContent).toContain("<!-- open");
  });

  it("text written by others (no diagrams) shows every tag as text, as before", () => {
    const md =
      "Press <kbd>K</kbd><br>\n\n<details>\n<summary>S</summary>\n</details>\n\n<!-- c -->";
    const el = dom(renderMarkdown(md, null, { diagrams: false }).html);
    expect(el.querySelector("kbd, br, details, summary")).toBeNull();
    expect(el.textContent).toContain("<kbd>K</kbd><br>");
    expect(el.textContent).toContain("<!-- c -->");
    expect(
      dom(renderMarkdown(md, null, { diagrams: false, html: true }).html).querySelector("kbd"),
    ).not.toBeNull();
  });

  it("raw HTML in a heading is left out of its outline text and id", () => {
    const r = renderMarkdown("# Keys <kbd>Ctrl</kbd>", "a.md");
    expect(r.headings).toEqual([{ level: 1, text: "Keys Ctrl", id: "keys-ctrl" }]);
  });
});

describe("front matter, footnotes, alerts, table alignment (T-INV-66, DOC-18, DOC-19)", () => {
  it("front matter is a labelled YAML block, not a rule and a heading, and not in the outline", () => {
    const r = render("---\nname: x\ndescription: y\n---\n\n# Title\n");
    expect(r.headings.map((h) => h.text)).toEqual(["Title"]);
    expect(r.el.querySelector("hr")).toBeNull();
    const fm = r.el.querySelector(".md-front-matter");
    expect(fm?.querySelector(".md-front-matter-label")).toHaveTextContent("Front matter");
    expect(fm?.querySelector("code.language-yaml")).toHaveTextContent("name: x description: y");
    expect(fm?.querySelector(".tok-propertyName")).not.toBeNull();
  });

  it("TOML front matter, and `---` blocks that are not front matter", () => {
    expect(render("+++\na = 1\n+++\n").el.querySelector("code.language-toml")).not.toBeNull();
    // Not on the first line, never closed, or inside a quote: Markdown as before.
    expect(render("\n---\na: b\n---\n").el.querySelector(".md-front-matter")).toBeNull();
    expect(render("---\na: b\n").el.querySelector(".md-front-matter")).toBeNull();
    expect(render("> ---\n> a\n> ---\n").el.querySelector(".md-front-matter")).toBeNull();
  });

  it("footnotes: numbered references, notes at the end with links back", () => {
    const r = render("One[^a] two[^b] again[^a].\n\n[^b]: Bee.\n[^a]: Ay.\n[^unused]: Never.\n");
    expect([...r.el.querySelectorAll("sup.footnote-ref a")].map((a) => a.textContent)).toEqual([
      "[1]",
      "[2]",
      "[1:1]",
    ]);
    const items = [...r.el.querySelectorAll("section.footnotes li.footnote-item")];
    expect(items.map((li) => [li.id, li.textContent?.replace(/\s*↩︎/g, "").trim()])).toEqual([
      ["fn1", "Ay."],
      ["fn2", "Bee."],
    ]);
    expect(r.el.querySelector("#fn1 a.footnote-backref")?.getAttribute("title")).toBe(
      "Back to the reference",
    );
    // `^[inline]` notes are not GitHub's: left as text.
    expect(render("x^[note]").el.textContent).toContain("^[note]");
  });

  it("footnotes in the main-document profile: labels, every definition, no ids or links", () => {
    const md = "Ref[^n].\n\n[^n]: Note.\n[^m]: Other.\n";
    const el = dom(renderMarkdown(md, "a.md", { page: true }).html);
    expect(el.querySelector("[id], a")).toBeNull();
    expect(el.querySelector("sup.footnote-ref")).toHaveTextContent("n");
    expect(
      [...el.querySelectorAll(".footnote-item .footnote-label")].map((e) => e.textContent),
    ).toEqual(["n", "m"]);
    const refsOnly = dom(renderMarkdown(md, "a.md", { page: true, notes: false }).html);
    expect(refsOnly.querySelector(".footnotes")).toBeNull();
    expect(refsOnly.querySelector("sup.footnote-ref")).toHaveTextContent("n");
  });

  it("GitHub alerts get a title and a class; other quotes stay quotes", () => {
    const r = render(
      "> [!WARNING]\n> Careful.\n\n> [!tip]\n>\n> Second paragraph.\n\n> [!NOTE] same line\n\n> [!OTHER]\n> x\n",
    );
    const quotes = [...r.el.querySelectorAll("blockquote")];
    expect(quotes.map((q) => q.className)).toEqual([
      "md-alert md-alert-warning",
      "md-alert md-alert-tip",
      "",
      "",
    ]);
    expect(quotes[0]!.querySelector(".md-alert-title")).toHaveTextContent("Warning");
    expect(quotes[0]!.textContent).not.toContain("[!WARNING]");
    expect(quotes[1]!.querySelectorAll("p")).toHaveLength(2);
  });

  it("table column alignment survives as `align`, without `style`", () => {
    const r = render("| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |\n");
    expect([...r.el.querySelectorAll("td")].map((td) => td.getAttribute("align"))).toEqual([
      "left",
      "center",
      "right",
    ]);
    expect(r.el.querySelector("[style]")).toBeNull();
  });
});
