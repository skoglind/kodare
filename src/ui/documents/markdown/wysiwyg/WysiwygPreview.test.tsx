// T-CHG-10 — writing in the Markdown preview (AC-CHG10-01..06, D-087).
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WysiwygPreview } from "./WysiwygPreview";
import { renderDiagrams } from "../mermaid";

vi.mock("../mermaid", async (original) => ({
  ...(await original<typeof import("../mermaid")>()),
  renderDiagrams: vi.fn(async () => undefined),
}));

const SOURCE = [
  "# Notes",
  "",
  "Some *text* here.",
  "",
  "* [ ] open",
  "* [x] done",
  "",
  "| a | b |",
  "|---|---|",
  "| 1 | 2 |",
  "",
  "<script>alert(1)</script>",
  "",
].join("\n");

function show(
  text = SOURCE,
  readImage = vi.fn(async (_projectId: string, _path: string) => new ArrayBuffer(1)),
) {
  const onChange = vi.fn();
  const props = {
    projectId: "p1",
    title: "notes.md",
    path: "notes.md",
    text,
    onChange,
    readImage,
    openUrl: vi.fn(async () => undefined),
    openDocument: vi.fn(),
    notify: vi.fn(),
  };
  const r = render(<WysiwygPreview {...props} />);
  const editor = screen.getByRole("textbox", { name: "Preview of notes.md (editable)" });
  return { ...r, props, onChange, editor };
}

describe("the editable preview", () => {
  it("shows the document rendered and editable; unmodelled blocks render read-only (AC-CHG10-03)", () => {
    const { editor } = show();
    expect(editor).toHaveAttribute("contenteditable", "true");
    expect(editor.querySelector("h1")?.textContent).toBe("Notes");
    expect(editor.querySelector("em")?.textContent).toBe("text");
    const raw = editor.querySelector(".md-raw")!;
    expect(raw.querySelector("table")).not.toBeNull();
    expect(raw).toHaveAttribute("contenteditable", "false");
  });

  it("no raw HTML reaches the DOM (AC-CHG10-05)", () => {
    const { editor } = show();
    expect(editor.querySelector("script")).toBeNull();
    expect(editor.textContent).toContain("<script>alert(1)</script>");
  });

  it("a task box toggles its item; only that list's source changes (AC-CHG10-01)", async () => {
    const { editor, onChange } = show();
    const boxes = editor.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    expect([...boxes].map((b) => b.checked)).toEqual([false, true]);
    act(() => fireEvent.click(boxes[0]!));
    expect(onChange).toHaveBeenCalledWith(SOURCE.replace("* [ ] open", "* [x] open"));
  });

  it("typing in a block changes that block's source only (AC-CHG10-01)", async () => {
    const { editor, onChange } = show();
    const h1 = editor.querySelector("h1")!.firstChild as Text;
    act(() => {
      h1.data = "Notes and more";
    });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange).toHaveBeenLastCalledWith(SOURCE.replace("# Notes", "# Notes and more"));
  });

  it("a text changed elsewhere is shown (Edit mode, a reload)", async () => {
    const { rerender, props, editor } = show();
    rerender(<WysiwygPreview {...props} text={"# Other\n"} />);
    await waitFor(() => expect(editor.querySelector("h1")?.textContent).toBe("Other"));
  });

  it("a plain click on a link does not open it; Ctrl+click does (AC-CHG10-06)", () => {
    const { editor, props } = show("See [site](https://example.com).\n");
    const a = editor.querySelector("a")!;
    fireEvent.click(a);
    expect(props.openUrl).not.toHaveBeenCalled();
    fireEvent.click(a, { ctrlKey: true });
    expect(props.openUrl).toHaveBeenCalledWith("https://example.com");
  });

  it("Ctrl+click on an #anchor scrolls to its heading; the hover says Ctrl+click (F-M13-R-06)", () => {
    const { editor } = show("# Top\n\nSee [usage](#usage-notes).\n\n## Usage notes\n\ntext\n");
    const h2 = editor.querySelector("h2")!;
    const scroll = vi.fn();
    h2.scrollIntoView = scroll;
    const a = editor.querySelector("a")!;
    expect(a).toHaveAttribute("title", "Ctrl+click to open");
    expect(fireEvent.click(a)).toBe(false); // plain click: no navigation (default prevented)
    expect(scroll).not.toHaveBeenCalled();
    fireEvent.click(a, { ctrlKey: true });
    expect(scroll).toHaveBeenCalled();
  });

  it("WebKit's menu is suppressed on links in raw blocks too (F-M13-S-03)", () => {
    const { editor } = show("| a | b |\n|---|---|\n| [l](https://e.com) | 2 |\n");
    const a = editor.querySelector(".md-raw a")!;
    expect(fireEvent.contextMenu(a)).toBe(false);
    expect(fireEvent.contextMenu(editor.querySelector(".md-raw td:last-child")!)).toBe(true);
  });

  it("numbers each raw block's diagrams across the document, one block after another (F-M13-S-01)", async () => {
    const draw = vi.mocked(renderDiagrams);
    draw.mockClear();
    const fence = "```mermaid\ngraph TD;A\n```\n";
    show(["Text", fence, fence, "* item\n\n  ```mermaid\n  graph TD;B\n  ```\n", fence].join("\n"));
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    // The list is modelled (its fence is code there, not drawn): the last diagram is the third.
    expect(draw.mock.calls.map((c) => c[2])).toEqual([0, 1, 2]);
  });

  it("WebKit's menu is suppressed on links and images, kept on text (F-T-M3-09-01)", () => {
    const { editor } = show("Text [l](https://e.com) ![i](data:image/png;base64,AA==)\n");
    expect(fireEvent.contextMenu(editor.querySelector("a")!)).toBe(false);
    expect(fireEvent.contextMenu(editor.querySelector("img")!)).toBe(false);
    expect(fireEvent.contextMenu(editor.querySelector("p")!)).toBe(true);
  });

  it("an image used twice is read once; URLs are revoked on close; a missing one gets a note (F-M3-S-01)", async () => {
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const readImage = vi.fn(async (_p: string, path: string) => {
      if (path.endsWith("gone.png")) throw { kind: "NotFound", message: "not found" };
      return new ArrayBuffer(1);
    });
    const { editor, props, unmount } = show(
      "![a](img/a.png) ![b](img/a.png)\n\n![c](img/gone.png)\n",
      readImage,
    );
    await waitFor(() => expect(editor.querySelectorAll("img[src='blob:x']")).toHaveLength(2));
    expect(props.readImage.mock.calls.filter((c) => String(c[1]).endsWith("a.png"))).toHaveLength(
      1,
    );
    await waitFor(() => expect(editor.textContent).toContain("[image not shown: img/gone.png"));
    unmount();
    expect(revoke).toHaveBeenCalledWith("blob:x");
    create.mockRestore();
    revoke.mockRestore();
  });

  it("link reference definitions show as written; raw blocks bring no ids into the page", () => {
    const { editor } = show("Para [x][r].\n\n[r]: https://e.com\n\n| [h](#a) |\n|---|\n| 1 |\n");
    const raws = editor.querySelectorAll(".md-raw");
    expect(raws[0]!.querySelector("a")?.getAttribute("href")).toBe("https://e.com");
    expect(raws[1]!.querySelector("pre.md-raw-source")?.textContent).toBe("[r]: https://e.com");
    expect(editor.querySelector("[id]")).toBeNull();
  });
});
