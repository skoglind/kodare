import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { FileContent, TextEncoding } from "../../ipc/types";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import * as D from "../../state/documents";
import { isReadOnly } from "../../test/editor";
import { base, setup, editor, text, type } from "./documentsPanel.testkit";

describe("files that are not shown as UTF-8 text", () => {
  it("shows text in another encoding read-only with the encoding named", async () => {
    const encoded = (text: string, encoding: TextEncoding): FileContent => ({
      kind: "text",
      text,
      editable: false,
      baseline: base(text.length),
      encoding,
    });
    const { store } = setup({
      "latin1.txt": encoded("café\n", "windows-1252"),
      "wide.txt": encoded("wide\n", "utf-16le"),
      "broken.txt": encoded("r�ka\n", "utf-8-invalid"),
    });
    act(() => store.getState().open("latin1.txt"));
    expect(await screen.findByText("Read-only: Windows-1252 (Latin-1)")).toBeVisible();
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit).toHaveAttribute("aria-disabled", "true");
    expect(edit).toHaveAttribute("title", "Read-only: Windows-1252 (Latin-1)");
    expect(isReadOnly("latin1.txt")).toBe(true);
    act(() => store.getState().open("wide.txt"));
    expect(await screen.findByText("Read-only: UTF-16 LE")).toBeVisible();
    act(() => store.getState().open("broken.txt"));
    expect(await screen.findByText(/^Read-only: .*shown as �/)).toBeVisible();
  });

  it("shows the head of a file over 50 MiB read-only, with its size", async () => {
    const text = "first line\nsecond line\n";
    const { store } = setup({
      "huge.log": {
        kind: "text",
        text,
        editable: false,
        baseline: base(text.length),
        truncated: 2.5 * 1024 * 1024 * 1024,
      },
    });
    act(() => store.getState().open("huge.log"));
    expect(await screen.findByText(/^Read-only: the first 5 MB of 2.5 GB/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-disabled", "true");
    expect(isReadOnly("huge.log")).toBe(true);
  });
});

describe("file sync", () => {
  it("unsaved edits and a change on disk: conflict; overwrite (confirmed) and discard (confirmed)", async () => {
    const { store, disk, ipc } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("mine!");
    disk["a.txt"] = "theirs, longer";
    act(() => store.getState().checkDisk(["a.txt"]));
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("changed on disk, and you have unsaved changes");
    expect(text()).toBe("mine!");
    expect(await act(() => store.getState().save("a.txt"))).toBe("conflict");
    expect(disk["a.txt"]).toBe("theirs, longer");
    fireEvent.click(within(banner).getByRole("button", { name: "Overwrite disk…" }));
    fireEvent.click(screen.getByRole("button", { name: "Overwrite" }));
    await waitFor(() => expect(disk["a.txt"]).toBe("mine!"));
    expect(ipc.fsWriteFile).toHaveBeenLastCalledWith("p1", "a.txt", "mine!", {
      expected: expect.objectContaining({ size: "theirs, longer".length }),
      force: false,
      root: "project",
      noBackup: false,
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    type("mine again");
    disk["a.txt"] = "theirs once more";
    act(() => store.getState().checkDisk(["a.txt"]));
    const again = await screen.findByRole("alert");
    fireEvent.click(within(again).getByRole("button", { name: "Discard mine…" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard mine" }));
    await waitFor(() => expect(text()).toBe("theirs once more"));
    expect(D.isDirty(store.getState().docs[0]!)).toBe(false);
  });

  it("deleted on disk with unsaved changes: Save recreates it with the text in the tab", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("alpha, mine");
    delete disk["a.txt"];
    act(() => store.getState().checkDisk(["a.txt"]));
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("a.txt was deleted on disk.");
    fireEvent.click(within(banner).getByRole("button", { name: "Save (recreate)" }));
    await waitFor(() => expect(disk["a.txt"]).toBe("alpha, mine"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("file sync: reloads, deletions and confirmations", () => {
  const view = () => EditorView.findFromDOM(editor())!;

  it("after a reload, undo takes back the user's own edit and the caret stays", async () => {
    const { store, disk } = setup({ "c.txt": "line one\nline two\nline three" });
    act(() => store.getState().open("c.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("line one\nline two\nline three"));
    act(() => view().dispatch({ changes: { from: 0, insert: "X" }, selection: { anchor: 3 } }));
    await act(() => store.getState().save("c.txt"));
    disk["c.txt"] = "Xline one\nline two\nline THREE!";
    act(() => store.getState().checkDisk(["c.txt"]));
    await waitFor(() => expect(text()).toBe("Xline one\nline two\nline THREE!"));
    expect(view().state.selection.main.head).toBe(3);
    act(() => void undo(view()));
    expect(text()).toBe("line one\nline two\nline THREE!");
  });

  it("a reload that changes the line separator writes the new one", async () => {
    const { store, disk } = setup({ "c.txt": "a\nb" });
    act(() => store.getState().open("c.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("a\nb"));
    disk["c.txt"] = "a\r\nb\r\nc";
    act(() => store.getState().checkDisk(["c.txt"]));
    await waitFor(() => expect(text()).toBe("a\nb\nc"));
    act(() => view().dispatch({ changes: { from: view().state.doc.length, insert: "!" } }));
    expect(store.getState().docs.find((d) => d.id === "c.txt")!.text).toBe("a\r\nb\r\nc!");
  });
});
