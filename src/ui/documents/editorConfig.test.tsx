import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EditorConfig } from "../../ipc/types";
import * as D from "../../state/documents";
import { editor, setup } from "./documentsPanel.testkit";

const RULES: EditorConfig = {
  indentStyle: "space",
  indentSize: 2,
  trimTrailingWhitespace: true,
  insertFinalNewline: true,
  files: [".editorconfig"],
};

async function openInEdit(rules: EditorConfig | null, text = "a  \nb\t") {
  const editorConfig = vi.fn(async () => rules ?? { files: [] });
  const s = setup({ "x.txt": text }, "", { editorConfig });
  act(() => s.store.getState().open("x.txt"));
  await screen.findByRole("textbox", { name: "Contents of x.txt" });
  act(() => s.store.getState().setMode("x.txt", "edit"));
  await waitFor(() => expect(editorConfig).toHaveBeenCalledWith("p1", "x.txt", "project"));
  return { ...s, editorConfig };
}

describe(".editorconfig in Edit", () => {
  it("Format applies the whitespace rules as one undo step; the file is not saved", async () => {
    const { store, disk } = await openInEdit(RULES);
    const format = await screen.findByRole("button", { name: "Format" });
    expect(format).toHaveAttribute(
      "title",
      expect.stringContaining("trims trailing whitespace, ends the file with a line break"),
    );
    fireEvent.click(format);
    const view = EditorView.findFromDOM(editor())!;
    await waitFor(() => expect(view.state.sliceDoc()).toBe("a\nb\n"));
    const doc = () => store.getState().docs.find((d) => d.id === "x.txt")!;
    expect(D.currentText(doc())).toBe("a\nb\n");
    expect(D.isDirty(doc())).toBe(true);
    expect(disk["x.txt"]).toBe("a  \nb\t");
    act(() => {
      undo(view);
    });
    expect(view.state.sliceDoc()).toBe("a  \nb\t");
    expect(D.isDirty(doc())).toBe(false);
  });
});
