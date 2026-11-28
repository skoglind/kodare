// AC-M3-20, -21, -22 — Markdown rendering and its safety (jsdom DOM assertions).
import { describe, expect, it } from "vitest";
import { renderMarkdown, sanitizeHtml, sanitizeSvg, slugger } from "./render";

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
  it("raw HTML produces no elements", () => {
    const { el } = render(
      '<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n<iframe src="https://e.com"></iframe>\n\n<div onclick="x()">d</div>',
    );
    expect(el.querySelector("script, iframe, [onerror], [onclick]")).toBeNull();
    expect(el.querySelectorAll("img")).toHaveLength(0);
    expect(el.textContent).toContain("<script>alert(1)</script>"); // shown as text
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
    const html = renderMarkdown("# T\n\n- [x] done\n- [ ] open\n", "a.md", true).html;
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
