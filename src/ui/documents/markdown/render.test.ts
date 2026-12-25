import { describe, expect, it } from "vitest";
import { renderMarkdown, sanitizeHtml, sanitizeSvg } from "./render";

const dom = (html: string) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d;
};
const render = (md: string, path = "docs/a.md") => {
  const r = renderMarkdown(md, path);
  return { ...r, el: dom(r.html) };
};

describe("Markdown safety", () => {
  it("raw HTML outside the subset produces no elements; allowed tags lose their other attributes", () => {
    const { el } = render(
      '<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n<iframe src="https://e.com"></iframe>\n\n<div onclick="x()">d</div>',
    );
    expect(el.querySelector("script, iframe, [onerror], [onclick]")).toBeNull();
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
});

describe("the sanitizer's own filters", () => {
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

  it("drops scripts, frames, forms, styles and handlers, though the parser lets none through", () => {
    const el = dom(
      sanitizeHtml(
        '<p style="position:fixed" onclick="a()">p</p><style>p {}</style><script>a()</script>' +
          '<form action="https://e.com"><button>b</button></form><iframe src="https://e.com"></iframe>',
      ),
    );
    expect(el.querySelector("p")?.attributes).toHaveLength(0);
    expect(el.querySelector("style, script, form, button, iframe")).toBeNull();
  });
});

describe("GFM, code and outline", () => {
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
});

describe("Mermaid output", () => {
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

describe("Diagrams off for text written by others", () => {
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

describe("the HTML subset", () => {
  const shown = (md: string) => dom(renderMarkdown(md, "docs/a.md").html);

  it("drops every attribute outside the subset, whatever the tag", () => {
    const md =
      '<p align="center" style="color:red" class="titlebar" id="x" onclick="a()" title="t">p</p>\n\n' +
      '<img src="a.png" width="10" height="10" style="x" onload="a()" srcset="b.png 2x" class="c" title="t">\n\n' +
      '<kbd class="k" style="x">K</kbd> <details ontoggle="a()" class="d"><summary onclick="a()">S</summary></details>';
    const allowed = ["align", "alt", "data-src-path", "open", "data-line"];
    const el = shown(md);
    const nodes = el.querySelectorAll("p[align], img, kbd, details, summary");
    expect(nodes.length).toBe(5);
    for (const node of nodes) {
      const names = [...node.attributes].map((a) => a.name);
      expect(
        names.filter((n) => !allowed.includes(n)),
        node.outerHTML,
      ).toEqual([]);
    }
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
    const el = shown(md);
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
      const el = shown(src);
      expect(el.querySelector(REFUSED), `${name}: ${src}`).toBeNull();
      expect(el.querySelector("[onerror], [onload], [onclick], [style], [srcset]")).toBeNull();
      expect(el.textContent).toContain(md.slice(0, md.indexOf(">") + 1));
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
    ]) {
      const el = shown(md);
      expect(el.querySelector("[onclick], [onerror], [title], [class='titlebar']"), md).toBeNull();
    }
  });

  it("entities in attribute values are read, then written escaped", () => {
    const el = shown('<img src="a&amp;b.png" alt="&quot;x&quot; &lt;y&gt;">');
    const img = el.querySelector("img");
    expect(img?.getAttribute("data-src-path")).toBe("docs/a&b.png");
    expect(img?.getAttribute("alt")).toBe('"x" <y>');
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
});
