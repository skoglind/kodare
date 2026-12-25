import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RemoteText } from "./CommentCard";

function show(text: string, openUrl = vi.fn(() => Promise.resolve())) {
  render(
    <RemoteText projectId="p" title="t" text={text} openUrl={openUrl} notify={vi.fn()} compact />,
  );
  const root = screen.getByRole("document", { name: "Preview of t" }).shadowRoot!;
  return { root, openUrl };
}

describe("RemoteText (text written by others)", () => {
  it("never loads images, draws mermaid fences as code and drops raw HTML scripts", async () => {
    const { root } = show(
      "![pic](a.png)\n\n```mermaid\ngraph TD;A-->B\n```\n\n<script>x()</script>",
    );
    await waitFor(() => expect(root.querySelector("pre")).not.toBeNull());
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector(".md-mermaid")).toBeNull();
    expect(root.querySelector("script")).toBeNull();
  });
});
