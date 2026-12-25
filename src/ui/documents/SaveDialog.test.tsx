import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { setup, tab, editor, type } from "./documentsPanel.testkit";

describe("save dialog", () => {
  it("'+' opens Untitled-1; Ctrl+S opens the save dialog in the Explorer's folder; Save binds the tab", async () => {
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
});
