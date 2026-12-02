// A failed backup's question and the draft recovery card (J15, J12, D-144): split from DocumentsPanel.test.tsx by
// view (T-INV-68, DOC-26).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IpcError } from "../../ipc/types";
import * as D from "../../state/documents";
import { createStore } from "zustand/vanilla";
import type { DraftsState } from "../../state/drafts";
import { base, setup, text } from "./documentsPanel.testkit";

describe("a failed backup and drafts (J15, J12, D-144)", () => {
  it("a save whose backup failed asks; Save without backup saves once, Cancel keeps the changes", async () => {
    const { store, ipc, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    act(() => store.getState().edit("a.txt", "alpha!"));
    ipc.fsWriteFile.mockRejectedValueOnce(
      new IpcError("BackupFailed", "Kodare could not make a backup of a.txt: no space left"),
    );
    await act(() => store.getState().save("a.txt"));
    const ask = screen.getByRole("alertdialog", { name: "Save a.txt without a backup?" });
    expect(ask).toHaveTextContent("no space left");
    expect(ask).toHaveTextContent("Kodare keeps no copy of what it held before");
    // The safe answer has the focus; Escape cancels.
    expect(within(ask).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(ask, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(disk["a.txt"]).toBe("alpha");
    expect(D.isDirty(store.getState().docs[0]!)).toBe(true);
    // Again, and confirmed: saved once without a backup.
    ipc.fsWriteFile.mockRejectedValueOnce(new IpcError("BackupFailed", "no space left"));
    await act(() => store.getState().save("a.txt"));
    const again = screen.getByRole("alertdialog", { name: "Save a.txt without a backup?" });
    await act(async () =>
      fireEvent.click(within(again).getByRole("button", { name: "Save without backup" })),
    );
    expect(disk["a.txt"]).toBe("alpha!");
    expect(ipc.fsWriteFile).toHaveBeenLastCalledWith(
      "p1",
      "a.txt",
      "alpha!",
      base(5),
      false,
      "project",
      true,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("the recovery card lists the drafts with Restore and Discard", async () => {
    const restore = vi.fn(async () => undefined);
    const discard = vi.fn(async () => undefined);
    const drafts = createStore<DraftsState>(() => ({
      recovery: [
        {
          key: "file:project:docs/a.md",
          kind: "file",
          path: "docs/a.md",
          root: "project",
          title: "a.md",
          text: "x",
          baseline: null,
          savedMs: Date.UTC(2026, 10, 28, 9, 0),
        },
        {
          key: "untitled:Untitled-2",
          kind: "untitled",
          path: null,
          root: null,
          title: "Untitled-2",
          text: "y",
          baseline: null,
          savedMs: 1,
        },
      ],
      restore,
      discard,
    }));
    setup({}, "", { drafts: () => drafts });
    const card = screen.getByRole("group", { name: "Recover unsaved changes" });
    expect(card).toHaveTextContent("Unsaved changes from an earlier session");
    expect(card).toHaveTextContent("docs/a.md");
    expect(card).toHaveTextContent("new document, not saved yet");
    fireEvent.click(within(card).getByRole("button", { name: "Restore a.md" }));
    expect(restore).toHaveBeenCalledWith("file:project:docs/a.md");
    // Discard asks first, Cancel focused; Cancel keeps the draft (T-INV-03, DOC-27).
    fireEvent.click(within(card).getByRole("button", { name: "Discard the draft of Untitled-2" }));
    expect(discard).not.toHaveBeenCalled();
    expect(card).toHaveTextContent("Delete this draft? Its text cannot be restored.");
    expect(within(card).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
    expect(discard).not.toHaveBeenCalled();
    fireEvent.click(within(card).getByRole("button", { name: "Discard the draft of Untitled-2" }));
    fireEvent.click(within(card).getByRole("button", { name: "Delete the draft of Untitled-2" }));
    expect(discard).toHaveBeenCalledWith("untitled:Untitled-2");
    // Discard all asks with the number of drafts.
    fireEvent.click(within(card).getByRole("button", { name: "Discard all" }));
    expect(discard).toHaveBeenCalledTimes(1);
    expect(card).toHaveTextContent("Delete 2 drafts? Their text cannot be restored.");
    expect(within(card).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(card).getByRole("button", { name: "Delete 2 drafts" }));
    expect(discard).toHaveBeenCalledTimes(3);
    act(() => drafts.setState({ recovery: [] }));
    expect(screen.queryByRole("group", { name: "Recover unsaved changes" })).toBeNull();
  });
});
