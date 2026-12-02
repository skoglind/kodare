// T-INV-77 (DOC-07, DEC-000015 `formatting`, D-285, D-286): the project's .editorconfig in Edit — its indentation,
// the Format button (its whitespace rules as one undo step), the charset check — and nothing without one.
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EditorConfig } from "../../ipc/types";
import * as D from "../../state/documents";
import { editor, setup } from "./documentsPanel.testkit";
import { withEditorConfig, type Indentation } from "./indentation";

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

describe(".editorconfig in Edit (T-INV-77)", () => {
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

  it("Format converts line breaks to end_of_line (the text's undo keeps the new breaks)", async () => {
    const { store } = await openInEdit({ endOfLine: "crlf", files: [".editorconfig"] }, "a\nb\n");
    fireEvent.click(await screen.findByRole("button", { name: "Format" }));
    const doc = () => store.getState().docs.find((d) => d.id === "x.txt")!;
    await waitFor(() => expect(D.currentText(doc())).toBe("a\r\nb\r\n"));
  });

  it("says so when the text already follows the rules", async () => {
    const { services } = await openInEdit(RULES, "a\nb\n");
    fireEvent.click(await screen.findByRole("button", { name: "Format" }));
    await waitFor(() =>
      expect(services.notify).toHaveBeenCalledWith("x.txt already follows .editorconfig"),
    );
  });

  it("shows the indentation it sets and no Format without whitespace rules", async () => {
    await openInEdit({
      indentStyle: "tab",
      indentSize: 8,
      tabWidth: 8,
      files: ["sub/.editorconfig"],
    });
    const label = await screen.findByText("Tabs: 8 (.editorconfig)");
    expect(label).toHaveAttribute(
      "title",
      "Indentation from sub/.editorconfig: Tab and Enter indent with it",
    );
    expect(screen.queryByRole("button", { name: "Format" })).toBeNull();
  });

  it("without .editorconfig: no Format, the file's own indentation", async () => {
    await openInEdit(null, "a\n  b\n  c\n");
    expect(await screen.findByText("Spaces: 2")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Format" })).toBeNull();
  });

  it("checks charset without converting", async () => {
    await openInEdit({ charset: "latin1", files: [".editorconfig"] });
    expect(
      await screen.findByText(".editorconfig asks for latin1; Kodare saves UTF-8 only."),
    ).toBeVisible();
  });
});

describe("withEditorConfig (T-INV-77)", () => {
  const found: Indentation = { kind: "spaces", width: 4, detected: true };
  it("keeps what the file uses where .editorconfig says nothing", () => {
    expect(withEditorConfig(found, null)).toBe(found);
    expect(withEditorConfig(found, { files: [], trimTrailingWhitespace: true })).toBe(found);
  });
  it("takes its style and size", () => {
    expect(withEditorConfig(found, { indentStyle: "tab", tabWidth: 8, files: [] }, 4)).toEqual({
      kind: "tabs",
      width: 8,
      detected: true,
      editorConfig: true,
    });
    expect(withEditorConfig(found, { indentSize: 2, files: [] })).toMatchObject({
      kind: "spaces",
      width: 2,
    });
    expect(withEditorConfig(found, { indentStyle: "space", files: [] })).toMatchObject({
      kind: "spaces",
      width: 4,
      editorConfig: true,
    });
    expect(withEditorConfig(found, { indentStyle: "tab", files: [] }, 3)).toMatchObject({
      kind: "tabs",
      width: 3,
    });
  });
});
