import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as D from "../../state/documents";
import { setup, tab, text } from "./documentsPanel.testkit";

describe("Restore backup…", () => {
  it("Restore backup… lists the versions and loads the chosen one as unsaved changes", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore backup…" }));
    const dialog = await screen.findByRole("dialog", { name: "Restore a backup of a.txt" });
    const choices = await within(dialog).findAllByRole("radio");
    expect(choices).toHaveLength(2);
    expect(choices[0]).toBeChecked(); // the newest
    fireEvent.click(choices[1]!);
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Restore" })));
    await waitFor(() => expect(text()).toBe("old"));
    expect(screen.queryByRole("dialog")).toBeNull();
    // Once the dialog is gone, so Ctrl+S works (focus given while it was open fell to the body).
    await waitFor(() => expect(tab("a.txt")).toHaveFocus());
    expect(D.isDirty(store.getState().docs[0]!)).toBe(true);
    expect(disk["a.txt"]).toBe("alpha"); // not written until Save
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore backup…" }));
    const again = await screen.findByRole("dialog", { name: "Restore a backup of a.txt" });
    expect(await within(again).findByRole("alert")).toHaveTextContent(
      "replaces your unsaved changes",
    );
  });
});
