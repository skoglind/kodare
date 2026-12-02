// Restore backup… (REQ-DOC-25, AC-M4-24): split from DocumentsPanel.test.tsx by view (T-INV-68, DOC-26).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as D from "../../state/documents";
import { setup, tab, text } from "./documentsPanel.testkit";

describe("Restore backup… (REQ-DOC-25)", () => {
  it("Restore backup… lists the versions and loads the chosen one as unsaved changes (REQ-DOC-25, AC-M4-24)", async () => {
    const { store, services, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore backup…" }));
    const dialog = await screen.findByRole("dialog", { name: "Restore a backup of a.txt" });
    const choices = await within(dialog).findAllByRole("radio");
    expect(choices).toHaveLength(2);
    expect(choices[0]).toBeChecked(); // the newest
    expect(within(dialog).getByText(/— 3 B$/)).toBeInTheDocument();
    fireEvent.click(choices[1]!);
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Restore" })));
    await waitFor(() => expect(text()).toBe("old"));
    expect(screen.queryByRole("dialog")).toBeNull();
    // Back on the tab once the dialog is gone, so Ctrl+S works (focus given while it was open fell to the body).
    await waitFor(() => expect(tab("a.txt")).toHaveFocus());
    expect(D.isDirty(store.getState().docs[0]!)).toBe(true);
    expect(disk["a.txt"]).toBe("alpha"); // not written until Save
    expect(services.notify).toHaveBeenLastCalledWith(
      "Loaded the backup into a.txt as unsaved changes; Save writes it.",
    );

    // Over unsaved changes: the dialog says they are replaced.
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore backup…" }));
    const again = await screen.findByRole("dialog", { name: "Restore a backup of a.txt" });
    expect(await within(again).findByRole("alert")).toHaveTextContent("a.txt has unsaved changes");
    expect(
      within(again).getByRole("button", { name: "Replace unsaved changes" }),
    ).toBeInTheDocument();
    // The tab closes meanwhile (its changes discarded): the dialog goes with it.
    let closing: Promise<boolean> = Promise.resolve(true);
    act(() => {
      closing = store.getState().requestClose(["a.txt"]);
    });
    await act(async () => {
      await store.getState().answerClose("discard");
      await closing;
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Restore/ })).toBeNull());

    // A file without backups says so.
    act(() => store.getState().open("b.txt"));
    await waitFor(() => expect(text()).toBe("beta"));
    fireEvent.contextMenu(tab("b.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore backup…" }));
    expect(await screen.findByText(/No backups of b.txt/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
