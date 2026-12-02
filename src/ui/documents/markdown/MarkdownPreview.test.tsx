// T-INV-66 — the read-only preview's outline (DOC-21), links into other files' headings and footnotes (DOC-19).
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MarkdownPreview } from "./MarkdownPreview";
import { outlineTree } from "./Outline";

function show(text: string, extra: Partial<Parameters<typeof MarkdownPreview>[0]> = {}) {
  const props = {
    projectId: "p1",
    title: "a.md",
    path: "docs/a.md",
    text,
    readImage: vi.fn(async () => new ArrayBuffer(1)),
    openUrl: vi.fn(async () => undefined),
    openDocument: vi.fn(),
    notify: vi.fn(),
    ...extra,
  };
  const r = render(<MarkdownPreview {...props} />);
  const host = screen.getByRole("document", { name: "Preview of a.md" });
  return { ...r, props, root: host.shadowRoot! };
}

describe("outline (DOC-21)", () => {
  it("nests headings under the one before; a skipped level nests one step", () => {
    const tree = outlineTree([
      { level: 1, text: "A" },
      { level: 3, text: "B" },
      { level: 2, text: "C" },
      { level: 1, text: "D" },
    ]);
    const names = (b: ReturnType<typeof outlineTree>): unknown[] =>
      b.map((x) => [x.entry.text, ...names(x.children)]);
    expect(names(tree)).toEqual([["A", ["B"], ["C"]], ["D"]]);
  });

  it("the read-only preview shares it: nested, controlled, a heading takes the focus", () => {
    const { root } = show("# A\n\n## B\n\n# C\n");
    const toggle = screen.getByRole("button", { name: "Outline" });
    fireEvent.click(toggle);
    const nav = screen.getByRole("navigation", { name: "Outline" });
    expect(toggle).toHaveAttribute("aria-controls", nav.id);
    expect(nav.querySelectorAll(":scope > ul > li")).toHaveLength(2);
    expect(nav.querySelector(":scope > ul > li > ul button")).toHaveTextContent("B");
    const h2 = root.getElementById("b")!;
    h2.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByRole("button", { name: "B" }));
    expect(root.activeElement).toBe(h2);
  });
});

describe("links and anchors (DOC-19)", () => {
  it("a link to another file's heading opens it with the heading", () => {
    const { root, props } = show("[x](other.md#usage)\n");
    fireEvent.click(root.querySelector("a")!);
    expect(props.openDocument).toHaveBeenCalledWith("docs/other.md", "usage");
  });

  it("an anchor asked for on opening takes the focus; a missing one is reported", () => {
    const onAnchorDone = vi.fn();
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      value: scroll,
      configurable: true,
    });
    try {
      const { root, rerender, props } = show("# Top\n\n## Usage\n", {
        anchor: "Usage",
        onAnchorDone,
      });
      expect(onAnchorDone).toHaveBeenCalledWith(true);
      expect(root.activeElement).toBe(root.getElementById("usage"));
      rerender(<MarkdownPreview {...props} anchor="nope" />);
      expect(onAnchorDone).toHaveBeenLastCalledWith(false);
    } finally {
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("a footnote reference jumps to its note and back", () => {
    const { root } = show("Text[^n].\n\n[^n]: The note.\n");
    const note = root.getElementById("fn1")!;
    note.scrollIntoView = vi.fn();
    fireEvent.click(root.querySelector("sup.footnote-ref a")!);
    expect(root.activeElement).toBe(note);
    const ref = root.getElementById("fnref1")!;
    ref.scrollIntoView = vi.fn();
    fireEvent.click(root.querySelector("a.footnote-backref")!);
    expect(root.activeElement).toBe(ref);
  });
});
