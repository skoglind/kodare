// Mermaid in the preview: the diagram cap (F-M3-S-02, F-M13-S-01) and no global at-rules from a diagram (F-M13-S-02).
import { describe, expect, it, vi } from "vitest";
import { MAX_DIAGRAMS, renderDiagrams, withoutAtRules } from "./mermaid";

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async (id: string) => ({
      svg:
        `<svg id="${id}" xmlns="http://www.w3.org/2000/svg"><style>#${id} .node{fill:red;}` +
        `@keyframes tab-busy{0%{opacity:0;}100%{transform:scale(40);}}` +
        `@import url("x.css");#${id} .edge{stroke:blue;}</style><g class="node"></g></svg>`,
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

  it("counts from `first`: a block alone past the document's cap is not drawn (F-M13-S-01)", async () => {
    const host = placeholders(2);
    await renderDiagrams(host, ["graph TD;A", "graph TD;B"], MAX_DIAGRAMS - 1);
    const [a, b] = host.querySelectorAll(".md-mermaid");
    expect(a!.querySelector("svg")).not.toBeNull();
    expect(b!.textContent).toContain(`only the first ${MAX_DIAGRAMS} diagrams`);
  });
});
