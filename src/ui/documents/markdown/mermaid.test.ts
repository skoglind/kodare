// Mermaid in the preview: the diagram cap (F-M3-S-02, F-M13-S-01) and no global at-rules from a diagram (F-M13-S-02).
import mermaid from "mermaid";
import { describe, expect, it, vi } from "vitest";
import { applyTheme, themeStore } from "../../appearance";
import { MAX_DIAGRAMS, mermaidThemeOf, renderDiagrams, withoutAtRules } from "./mermaid";

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async (id: string, source: string) => ({
      svg:
        `<svg id="${id}" xmlns="http://www.w3.org/2000/svg"><style>#${id} .node{fill:red;}` +
        `@keyframes tab-busy{0%{opacity:0;}100%{transform:scale(40);}}` +
        `@import url("x.css");#${id} .edge{stroke:blue;}` +
        // What a diagram's `themeCSS` would add if it got out of Mermaid's `#id { … }` nesting (BL-06).
        (source.includes("themeCSS")
          ? `body{display:none;}.titlebar,#${id} .a{color:red;}#${id}~*{opacity:0;}` +
            `#${id}+.x{opacity:0;}#${id}0 .b{c:d;}#${id}\\30 .e{c:d;}#${id}{& ~ *{opacity:0;}}` +
            `#${id} .ok:is(.a, .b) > [data-x="~"]{fill:green;}`
          : "") +
        `</style><g class="node"></g></svg>`,
    })),
  },
}));

describe("withoutAtRules", () => {
  it("drops block and statement at-rules, keeps the rules, strings and comments", () => {
    expect(
      withoutAtRules(
        `a{color:red}@keyframes x{0%{opacity:0}}@import "y.css";b{content:"@keyframes {"}` +
          `/* @media */@media (x){c{d:e}}f{g:h}`,
      ),
    ).toBe(`a{color:red}b{content:"@keyframes {"}/* @media */f{g:h}`);
    expect(withoutAtRules("a{b:c}@keyframes open{")).toBe("a{b:c}");
  });
});

describe("renderDiagrams", () => {
  function placeholders(n: number): HTMLElement {
    const host = document.createElement("div");
    for (let i = 0; i < n; i++) {
      const el = document.createElement("div");
      el.className = "md-mermaid";
      el.dataset.mermaidIndex = String(i);
      host.append(el);
    }
    document.body.append(host);
    return host;
  }

  it("inserts the diagram without its at-rules (F-M13-S-02)", async () => {
    const host = placeholders(1);
    await renderDiagrams(host, ["graph TD;A"]);
    const style = host.querySelector("style")!.textContent!;
    expect(style).toContain(".node{fill:red;}");
    expect(style).toContain(".edge{stroke:blue;}");
    expect(style).not.toContain("keyframes");
    expect(style).not.toContain("@import");
  });

  it("keeps only rules that stay inside the diagram: themeCSS cannot restyle the page (BL-06)", async () => {
    // The editable preview's case: the diagram sits in Kodare's own document.
    const host = placeholders(1);
    const app = document.createElement("div");
    app.className = "titlebar";
    document.body.append(app);
    await renderDiagrams(host, ['%%{init: {"themeCSS": "x"}}%%\ngraph TD;A']);
    const svg = host.querySelector("svg")!;
    const style = svg.querySelector("style")!.textContent!;
    expect(style).toContain(`#${svg.id} .node{fill:red;}`);
    expect(style).toContain(`#${svg.id} .ok:is(.a, .b) > [data-x="~"]{fill:green;}`);
    for (const out of ["body{", ".titlebar", "~*", "+.x", `#${svg.id}0`, ".e{", "& ~"]) {
      expect(style).not.toContain(out);
    }
    expect(getComputedStyle(document.body).display).not.toBe("none");
    expect(getComputedStyle(app).color).not.toMatch(/red|255, 0, 0/);
    app.remove();
  });

  it("counts from `first`: a block alone past the document's cap is not drawn (F-M13-S-01)", async () => {
    const host = placeholders(2);
    await renderDiagrams(host, ["graph TD;A", "graph TD;B"], MAX_DIAGRAMS - 1);
    const [a, b] = host.querySelectorAll(".md-mermaid");
    expect(a!.querySelector("svg")).not.toBeNull();
    expect(b!.textContent).toContain(`only the first ${MAX_DIAGRAMS} diagrams`);
  });

  it("a theme switch initialises Mermaid again and redraws the diagrams still on the page (T-THEME-d)", async () => {
    expect(mermaidThemeOf("dark")).toBe("dark");
    expect(mermaidThemeOf("light")).toBe("default");
    const init = vi.mocked(mermaid.initialize);
    const draw = vi.mocked(mermaid.render);
    const shown = placeholders(1);
    const removed = placeholders(1);
    await renderDiagrams(shown, ["graph TD;Shown"]);
    await renderDiagrams(removed, ["graph TD;Removed"]);
    // Mermaid was initialised in dark by an earlier draw (the mocks' calls are cleared between tests).
    removed.remove();
    draw.mockClear();
    const before = shown.querySelector("svg")!.id;
    try {
      applyTheme("light", document.documentElement, themeStore);
      await vi.waitFor(() => expect(draw.mock.calls.map((c) => c[1])).toContain("graph TD;Shown"));
      await vi.waitFor(() => expect(shown.querySelector("svg")!.id).not.toBe(before));
      expect(init).toHaveBeenLastCalledWith(expect.objectContaining({ theme: "default" }));
      // A diagram no longer on the page is not drawn again.
      expect(draw.mock.calls.map((c) => c[1])).not.toContain("graph TD;Removed");
    } finally {
      applyTheme("dark", document.documentElement, themeStore);
    }
  });
});
