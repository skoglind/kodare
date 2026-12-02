// The save dialog of an untitled document and Save as… (AC-M3-43, T-M4-07): split from DocumentsPanel.test.tsx by
// view (T-INV-68, DOC-26).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IpcError } from "../../ipc/types";
import { setup, tab, editor, text, type } from "./documentsPanel.testkit";

describe("save dialog (AC-M3-43)", () => {
  it("'+' opens Untitled-1; Ctrl+S opens the save dialog in the Explorer's folder; Save binds the tab (AC-M3-43)", async () => {
    const { store, disk } = setup({ "docs/taken.md": "x" }, "docs");
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    expect(tab("Untitled-1")).toHaveAttribute("aria-selected", "true");
    type("# Notes");
    expect(tab("Untitled-1")).toHaveAccessibleName("Untitled-1, unsaved changes");
    act(() => store.getState().newUntitled());
    expect(tab("Untitled-2")).toBeInTheDocument();
    fireEvent.click(tab("Untitled-1"));

    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Save Untitled-1" });
    const name = within(dialog).getByRole("textbox", { name: "File name" });
    expect(name).toHaveFocus();
    await waitFor(() =>
      expect(within(dialog).getByRole("treeitem", { name: "docs" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    // An existing name: error, nothing overwritten.
    fireEvent.change(name, { target: { value: "taken.md" } });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Save" })));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "A file named taken.md already exists",
    );
    expect(disk["docs/taken.md"]).toBe("x");
    fireEvent.change(name, { target: { value: "notes.md" } });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Save" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(disk["docs/notes.md"]).toBe("# Notes");
    expect(tab("notes.md")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "true");
  });

  it("Cancel in the save dialog keeps the untitled document", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    type("draft");
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true });
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(text()).toBe("draft");
  });

  it("the save dialog's folders work with the keyboard; a vanished folder falls back to the root", async () => {
    const { store } = setup({}, "gone");
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true });
    const dialog = await screen.findByRole("dialog");
    const tree = within(dialog).getByRole("tree", { name: "Folder" });
    await waitFor(() =>
      expect(within(dialog).getByRole("treeitem", { name: "Project folder" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(within(dialog).getByRole("treeitem", { name: "docs" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    await waitFor(() =>
      expect(within(dialog).getByRole("treeitem", { name: "notes" })).toBeInTheDocument(),
    );
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(within(dialog).getByRole("treeitem", { name: "notes" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(tree, { key: "ArrowLeft" });
    expect(within(dialog).getByRole("treeitem", { name: "docs" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(store.getState().saveAs).not.toBeNull();
  });
});

describe("save dialog errors (T-M4-07)", () => {
  it("a failed save says why in the dialog, which stays open", async () => {
    const { store, ipc } = setup();
    act(() => store.getState().newUntitled());
    await waitFor(() => expect(text()).toBe(""));
    type("draft");
    ipc.fsWriteFile.mockRejectedValueOnce(new IpcError("NotWritable", "docs is read-only"));
    await act(() => store.getState().save(store.getState().activeId!));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("File name"), { target: { value: "n.txt" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not save n.txt: docs is read-only",
    );
    expect(store.getState().saveAs).not.toBeNull();
  });
});
