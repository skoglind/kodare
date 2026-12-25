import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MarkdownPreview } from "./MarkdownPreview";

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

it("a drawing that copies itself many times over is named, not drawn", async () => {
  const heavy = `<svg>${`<use href="#a"/>`.repeat(40)}</svg>`;
  const { root } = show("![a](a.svg)\n", {
    readImage: vi.fn(async () => new TextEncoder().encode(heavy).buffer),
  });
  await vi.waitFor(() =>
    expect(root.querySelector(".md-blocked-image")).toHaveTextContent(
      "[image not shown: it may take long to draw: docs/a.svg]",
    ),
  );
  expect(root.querySelector("img")).toBeNull();
});

describe("links to other sites", () => {
  const click = (root: ShadowRoot, n = 0) => fireEvent.click(root.querySelectorAll("a")[n]!);

  it("one whose text is another site's address asks, with the target in full", () => {
    const { root, props } = show("[https://github.com/a](https://evil.example/a)\n");
    click(root);
    expect(props.openUrl).not.toHaveBeenCalled();
    expect(screen.getByText("https://evil.example/a")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(props.openUrl).toHaveBeenCalledWith("https://evil.example/a");
  });
});
