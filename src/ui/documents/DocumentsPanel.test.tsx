import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IpcError } from "../../ipc/types";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import * as D from "../../state/documents";
import { isReadOnly } from "../../test/editor";
import {
  base,
  setup,
  docTabs,
  tab,
  activeTitle,
  editor,
  text,
  type,
} from "./documentsPanel.testkit";

describe("DocumentsPanel", () => {
  it("switching tabs restores mode and unsaved edits", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    expect(isReadOnly(activeTitle())).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("alpha edited");
    act(() => store.getState().open("b.txt"));
    await waitFor(() => expect(text()).toBe("beta"));
    fireEvent.click(tab("a.txt"));
    expect(text()).toBe("alpha edited");
    expect(isReadOnly(activeTitle())).toBe(false);
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "true");
  });

  it("closing a dirty tab asks Save / Discard / Cancel", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("changed");
    fireEvent.click(screen.getByRole("button", { name: "Close a.txt" }));
    const dialog = screen.getByRole("alertdialog", { name: "Save the changes to a.txt?" });
    expect(within(dialog).getByRole("button", { name: "Save" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(tab("a.txt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close a.txt" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(disk["a.txt"]).toBe("changed");
    expect(docTabs()).toEqual([]);
  });

  it("a file reloaded with other line breaks is not taken for an edit", async () => {
    const { store, disk } = setup({ "m.txt": "a\r\nb\nc" });
    act(() => store.getState().open("m.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("a\nb\nc"));
    // Its breaks are not those that the editor gives a new line.
    disk["m.txt"] = "x\r\ny\nzz";
    act(() => store.getState().checkDisk(["m.txt"]));
    await waitFor(() => expect(text()).toBe("x\ny\nzz"));
    expect(tab("m.txt")).toHaveAccessibleName("m.txt");
  });
});

describe("DocumentsPanel by keyboard", () => {
  it("Ctrl+S saves with a non-Latin layout too (physical KeyS); held, it saves once", async () => {
    const { store, ipc, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("alpha!");
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true, repeat: true });
    expect(ipc.fsWriteFile).not.toHaveBeenCalled();
    fireEvent.keyDown(editor(), { key: "ы", code: "KeyS", ctrlKey: true });
    await waitFor(() => expect(disk["a.txt"]).toBe("alpha!"));
    expect(ipc.fsWriteFile).toHaveBeenCalledTimes(1);
  });
});

describe("CodeMirror views", () => {
  it("a file with mixed line breaks keeps them when edited and saved; undone, also after another tab, it is clean", async () => {
    const { store, disk } = setup({ "mixed.txt": "a\r\nb\nc\r\n" });
    act(() => store.getState().open("mixed.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("a\nb\nc\n"));
    const view = () => EditorView.findFromDOM(editor())!;
    const paste = () => act(() => view().dispatch({ changes: { from: 3, insert: "X\ny" } }));
    paste();
    act(() => store.getState().open("b.txt"));
    fireEvent.click(tab("mixed.txt, unsaved"));
    act(() => void undo(view()));
    expect(tab("mixed.txt")).toHaveAccessibleName("mixed.txt");
    paste();
    await act(() => store.getState().save("mixed.txt"));
    expect(disk["mixed.txt"]).toBe("a\r\nbX\r\ny\nc\r\n");
  });
});

it("undo survives Save As of an untitled document, hiding Documents and a rename", async () => {
  const { store, remount } = setup();
  act(() => store.getState().newUntitled());
  await waitFor(() => expect(text()).toBe(""));
  type("one two");
  await act(() => store.getState().saveAsPath(store.getState().activeId!, "n.txt"));
  await waitFor(() => expect(activeTitle()).toBe("n.txt"));
  remount();
  await waitFor(() => expect(text()).toBe("one two"));
  act(() => store.getState().pathMoved("n.txt", "m.txt"));
  await waitFor(() => expect(activeTitle()).toBe("m.txt"));
  act(() => void undo(EditorView.findFromDOM(editor())!));
  expect(text()).toBe("");
});

describe("DocumentsPanel preview tabs", () => {
  it("keystrokes a preview's view still holds keep it when another preview opens", () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt", { preview: true }));
    const old = store.getState().docs[0]!;
    // A view that hands its pending text over late (large documents).
    store.getState().setFlusher(D.editorKey(old), () => store.getState().edit(old.id, "typed"));
    act(() => store.getState().open("b.txt", { preview: true }));
    expect(store.getState().docs.map((d) => [d.id, d.preview, d.text])).toEqual([
      ["a.txt", false, "typed"],
      ["b.txt", true, null],
    ]);
  });
});

describe("safety of work", () => {
  it("a read-only file stays read-only until Edit anyway, asked once per tab", async () => {
    const { store } = setup({
      "locked.txt": {
        kind: "text",
        text: "keep",
        editable: true,
        baseline: base(4),
        readOnly: true,
      },
    });
    act(() => store.getState().open("locked.txt", { mode: "edit" }));
    const note = await screen.findByRole("note");
    expect(note).toHaveTextContent("Read-only on disk");
    expect(isReadOnly("locked.txt")).toBe(true);
    fireEvent.click(within(note).getByRole("button", { name: "Edit anyway" }));
    expect(screen.queryByRole("note")).toBeNull();
    expect(isReadOnly("locked.txt")).toBe(false);
    act(() => store.getState().open("locked.txt", { mode: "view" }));
    act(() => store.getState().open("locked.txt", { mode: "edit" }));
    expect(screen.queryByRole("note")).toBeNull();
  });

  describe("in a large text, which the editor hands over a little after the last key", () => {
    const large = "0123456789\n".repeat(30_000);
    const typed = async () => {
      const t = setup({ "large.txt": large });
      act(() => t.store.getState().open("large.txt", { mode: "edit" }));
      await waitFor(() => expect(text()).toBe(large));
      const view = EditorView.findFromDOM(editor())!;
      act(() => view.dispatch({ changes: { from: 0, insert: "last words " } }));
      return t;
    };

    it("a save at once writes what was typed last", async () => {
      const { store, disk } = await typed();
      await act(() => store.getState().save("large.txt"));
      expect(disk["large.txt"]).toBe(`last words ${large}`);
    });

    it("another tab at once keeps what was typed last", async () => {
      const { store } = await typed();
      act(() => store.getState().open("b.txt"));
      expect(tab("large.txt")).toHaveAccessibleName("large.txt, unsaved changes");
      fireEvent.click(tab("large.txt"));
      expect(text()).toBe(`last words ${large}`);
    });
  });

  it("a failed save says why in the tab and offers Save as…", async () => {
    const { store, ipc } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("mine");
    ipc.fsWriteFile.mockRejectedValueOnce(
      new IpcError("NotWritable", "saving needs write access to the folder."),
    );
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true });
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent(
      "Could not save a.txt: saving needs write access to the folder. Your text is only in this tab.",
    );
    fireEvent.click(within(banner).getByRole("button", { name: "Save as…" }));
    expect(await screen.findByRole("dialog", { name: "Save a.txt as" })).toBeInTheDocument();
  });
});
