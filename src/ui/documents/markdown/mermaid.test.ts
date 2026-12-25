import { describe, expect, it, vi } from "vitest";
import { renderDiagrams } from "./mermaid";
import { drawInFrame } from "./mermaidFrame";

vi.mock("./mermaidFrame", () => {
  let drawings = 0;
  return {
    drawInFrame: vi.fn(
      async (_owner: unknown, _theme: string, source: string) =>
        `<svg id="d-${++drawings}" xmlns="http://www.w3.org/2000/svg"><style>body{display:none}` +
        `</style><g class="node${source.includes("classes") ? " tab-busy" : ""}"></g></svg>`,
    ),
  };
});
const draw = vi.mocked(drawInFrame);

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

  it("a diagram cannot give its elements a class the app styles", async () => {
    const appCss = document.createElement("style");
    appCss.textContent = ".tab-busy{animation:spin 1s infinite;} .titlebar > .x{color:red;}";
    document.head.append(appCss);
    try {
      const host = placeholders(1);
      await renderDiagrams(host, ["graph TD;A:::tab-busy classes"]);
      const g = host.querySelector("svg g")!;
      expect(g.getAttribute("class")).toBe("node");
    } finally {
      appCss.remove();
    }
  });

  it("what cannot be drawn is shown as its text, with the reason, and the next is drawn", async () => {
    draw.mockRejectedValueOnce(new Error("Parse error on line 1"));
    const host = placeholders(2);
    await renderDiagrams(host, ["graph TD;<b>", "graph TD;B"]);
    const [a, b] = host.querySelectorAll(".md-mermaid");
    expect(a!.querySelector("p")!.textContent).toContain("Parse error on line 1");
    expect(a!.querySelector("pre")!.textContent).toBe("graph TD;<b>");
    expect(b!.querySelector("svg")).not.toBeNull();
  });

  it("the real Mermaid: strict, and its drawing keeps its colours through the sanitizer", async () => {
    vi.stubGlobal("mermaid", (await import("mermaid")).default);
    await import("./diagramFrame.js");
    const { port1, port2 } = new MessageChannel();
    window.dispatchEvent(
      Object.assign(new Event("message"), { data: "", ports: [port2 as unknown as MessagePort] }),
    );
    draw.mockImplementationOnce(async (_owner, theme, source) => {
      const answer = new Promise<{ svg: string }>((resolve) => {
        port1.onmessage = (e: MessageEvent) => resolve(e.data as { svg: string });
      });
      port1.postMessage({ theme, source, name: "d" });
      const { svg } = await answer;
      port1.close();
      return svg;
    });
    const host = placeholders(1);
    await renderDiagrams(host, [
      // What a document may try: its own configuration, HTML in a label, handlers, a script link,
      // an outside image.
      '%%{init: {"securityLevel": "loose", "themeCSS": "body{display:none}"}}%%\ngraph TD\n' +
        "  A[\"<b onmouseover='x()'>bold</b><img src=x onerror=x()>\"] --> B\n" +
        '  C@{ img: "https://example.org/a.png", label: "c" }\n' +
        '  click A call alert()\n  click B href "javascript:x()"',
    ]);
    const svg = host.querySelector("svg");
    expect(host.querySelector(".md-mermaid-error")?.textContent ?? "").toBe("");
    expect(svg!.querySelectorAll(".node").length).toBe(3);
    expect(svg!.querySelector(".node rect")!.getAttribute("fill")).toMatch(/^var\(--/);
    expect(svg!.getAttribute("style")).toContain("--mermaid-mainBkg");
    expect(svg!.outerHTML).not.toMatch(
      /<(script|a|img|b|foreignObject)[\s>]|href|javascript:|example\.org|display:\s*none/i,
    );
    expect(
      [...svg!.querySelectorAll("*")].flatMap((el) => el.getAttributeNames()),
    ).not.toContainEqual(expect.stringMatching(/^on/));
  });
});
