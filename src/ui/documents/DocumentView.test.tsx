// One document's content by kind (DocumentView.tsx): what cannot be shown, other encodings, the file-sync banners
// and the Diff mode — split from DocumentsPanel.test.tsx by view (T-INV-68, DOC-26).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FileContent, TextEncoding } from "../../ipc/types";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import * as D from "../../state/documents";
import { isReadOnly } from "../../test/editor";
import { base, setup, editor, text, type } from "./documentsPanel.testkit";

describe("files that are not shown as UTF-8 text (REQ-DOC-13, T-INV-63)", () => {
  it("explains binary and too large files instead of showing them (REQ-DOC-13)", async () => {
    const { store, services } = setup({
      "bin.dat": { kind: "binary", size: 2048 },
      "huge.log": { kind: "tooLarge", size: 60 * 1024 * 1024 },
    });
    act(() => store.getState().open("bin.dat"));
    expect(await screen.findByText(/looks like a binary file \(2 KB\)/)).toBeInTheDocument();
    // The note offers a way on: the file in the file manager (T-INV-63, DOC-08).
    fireEvent.click(screen.getByRole("button", { name: "Show in file manager" }));
    expect(services.ipc.revealInFileManager).toHaveBeenLastCalledWith("p1", "bin.dat");
    act(() => store.getState().open("huge.log"));
    expect(await screen.findByText(/too large to show \(60.0 MB\)/)).toHaveTextContent(
      "use a pager in a terminal (less -- 'huge.log' in its folder) or another program from the file manager.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Show in file manager" }));
    expect(services.ipc.revealInFileManager).toHaveBeenLastCalledWith("p1", "huge.log");
  });

  it("names a viewer for an image or PDF too large to show, and no pager (TASK-000098)", async () => {
    const { store, services } = setup({
      "photo.png": { kind: "tooLarge", size: 70 * 1024 * 1024 },
      "book.pdf": { kind: "tooLarge", size: 80 * 1024 * 1024 },
    });
    act(() => store.getState().open("photo.png"));
    expect(
      await screen.findByText(/photo\.png is too large to show \(70\.0 MB\)/),
    ).toHaveTextContent("Open it in an image viewer from the file manager.");
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show in file manager" }));
    expect(services.ipc.revealInFileManager).toHaveBeenLastCalledWith("p1", "photo.png");
    act(() => store.getState().open("book.pdf"));
    expect(await screen.findByText(/book\.pdf is too large to show/)).toHaveTextContent(
      "Open it in a PDF viewer from the file manager.",
    );
  });

  it("shows text in another encoding read-only with the encoding named (T-INV-63)", async () => {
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
    expect(
      await screen.findByText(/latin1\.txt is encoded as Windows-1252 \(Latin-1\), not UTF-8/),
    ).toHaveTextContent("shown read-only, since Kodare saves UTF-8 only");
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit).toBeDisabled();
    expect(edit).toHaveAttribute(
      "title",
      "Read-only: encoded as Windows-1252 (Latin-1); Kodare saves UTF-8 only",
    );
    expect(isReadOnly("latin1.txt")).toBe(true);
    act(() => store.getState().open("wide.txt"));
    expect(await screen.findByText(/wide\.txt is encoded as UTF-16 LE, not UTF-8/)).toBeVisible();
    act(() => store.getState().open("broken.txt"));
    expect(
      await screen.findByText(/broken\.txt is not valid UTF-8: its invalid bytes are shown as �/),
    ).toBeVisible();
  });

  it("shows the head of a file over 50 MiB read-only, with its size (T-INV-71, STAB-20)", async () => {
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
    expect(
      await screen.findByText(/huge\.log is 2560\.0 MB: only its first 5 MB are shown/),
    ).toHaveTextContent(
      "read-only. To read all of it, use a pager in a terminal (less -- 'huge.log' in its folder) or another program from the file manager.",
    );
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(isReadOnly("huge.log")).toBe(true);
  });

  it("offers the pager command, the file's folder in the terminal and the file manager (TASK-000098)", async () => {
    const text = "head\n";
    const head: FileContent = {
      kind: "text",
      text,
      editable: false,
      baseline: base(text.length),
      truncated: 60 * 1024 * 1024,
    };
    const openInTerminal = vi.fn(async () => undefined);
    const { store, services } = setup({ "logs/it's.log": head }, "", { openInTerminal });
    act(() => store.getState().open("logs/it's.log"));
    const notice = await screen.findByText(/it's\.log is 60\.0 MB/);
    // The name is quoted for the shell; nothing runs it: the command is copied, or the folder opened.
    expect(notice).toHaveTextContent("(less -- 'it'\\''s.log' in its folder)");
    fireEvent.click(within(notice).getByRole("button", { name: "Copy command" }));
    expect(services.ipc.clipboardWrite).toHaveBeenLastCalledWith(
      "clipboard",
      "less -- 'it'\\''s.log'",
    );
    fireEvent.click(within(notice).getByRole("button", { name: "Open folder in terminal" }));
    await waitFor(() => expect(openInTerminal).toHaveBeenLastCalledWith("p1", "logs"));
    fireEvent.click(within(notice).getByRole("button", { name: "Show in file manager" }));
    expect(services.ipc.revealInFileManager).toHaveBeenLastCalledWith("p1", "logs/it's.log");
    // The terminal is busy (or not running): said, nothing else happens.
    openInTerminal.mockRejectedValueOnce(new Error("the Personal terminal is busy with a command"));
    const notify = vi.mocked(services.notify);
    fireEvent.click(within(notice).getByRole("button", { name: "Open folder in terminal" }));
    await waitFor(() =>
      expect(notify).toHaveBeenLastCalledWith(
        "Could not open logs in the terminal: the Personal terminal is busy with a command",
      ),
    );
  });

  it("offers no terminal in the Documents window, nor a command for a name the shell would read differently", async () => {
    const text = "head\n";
    const head: FileContent = {
      kind: "text",
      text,
      editable: false,
      baseline: base(text.length),
      truncated: 60 * 1024 * 1024,
    };
    // The window's services have no `openInTerminal` (its window has no terminal).
    const { store } = setup({ "big.log": head, "back\\slash.log": head });
    act(() => store.getState().open("big.log"));
    const notice = await screen.findByText(/big\.log is 60\.0 MB/);
    expect(within(notice).getByRole("button", { name: "Copy command" })).toBeVisible();
    expect(within(notice).queryByRole("button", { name: "Open folder in terminal" })).toBeNull();
    expect(within(notice).getByRole("button", { name: "Show in file manager" })).toBeVisible();
    act(() => store.getState().open("back\\slash.log"));
    const other = await screen.findByText(/slash\.log is 60\.0 MB/);
    expect(other).toHaveTextContent("use a pager in a terminal (such as less) or another program");
    expect(within(other).queryByRole("button", { name: "Copy command" })).toBeNull();
  });
});

describe("file sync (T-M4-04)", () => {
  it("a clean tab reloads in place, shows it for a moment, and the reload is no undo step (AC-M4-03)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { store, disk } = setup();
      act(() => store.getState().open("a.txt", { mode: "edit" }));
      await waitFor(() => expect(text()).toBe("alpha"));
      disk["a.txt"] = "alpha and more";
      act(() => store.getState().checkDisk(["a.txt"]));
      await waitFor(() => expect(text()).toBe("alpha and more"));
      expect(screen.getByRole("status")).toHaveTextContent("Reloaded from disk");
      act(() => void undo(EditorView.findFromDOM(editor())!));
      expect(text()).toBe("alpha and more");
      await act(async () => void vi.advanceTimersByTime(2100));
      expect(screen.queryByText("Reloaded from disk")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("unsaved edits and a change on disk: conflict; view, overwrite (confirmed) and discard (confirmed) (AC-M4-04)", async () => {
    const { store, disk, ipc } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("mine!");
    disk["a.txt"] = "theirs, longer";
    act(() => store.getState().checkDisk(["a.txt"]));
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("changed on disk while you have unsaved changes");
    expect(text()).toBe("mine!");
    // Save is blocked.
    expect(await act(() => store.getState().save("a.txt"))).toBe("conflict");
    expect(disk["a.txt"]).toBe("theirs, longer");
    // View the disk version, read-only, and back.
    fireEvent.click(within(banner).getByRole("button", { name: "View disk version" }));
    await waitFor(() => expect(text()).toBe("theirs, longer"));
    fireEvent.click(within(banner).getByRole("button", { name: "Back to my version" }));
    await waitFor(() => expect(text()).toBe("mine!"));
    // Overwrite, confirmed: a forced write.
    fireEvent.click(within(banner).getByRole("button", { name: "Overwrite disk with mine…" }));
    fireEvent.click(screen.getByRole("button", { name: "Overwrite" }));
    await waitFor(() => expect(disk["a.txt"]).toBe("mine!"));
    expect(ipc.fsWriteFile).toHaveBeenLastCalledWith(
      "p1",
      "a.txt",
      "mine!",
      expect.anything(),
      true,
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    // Again, now discarding mine.
    type("mine again");
    disk["a.txt"] = "theirs once more";
    act(() => store.getState().checkDisk(["a.txt"]));
    const again = await screen.findByRole("alert");
    fireEvent.click(within(again).getByRole("button", { name: "Discard mine and reload…" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard mine" }));
    await waitFor(() => expect(text()).toBe("theirs once more"));
    expect(D.isDirty(store.getState().docs[0]!)).toBe(false);
  });

  it("deleted on disk: Save recreates it, Close closes (AC-M4-06)", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    delete disk["a.txt"];
    act(() => store.getState().checkDisk(["a.txt"]));
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("a.txt was deleted on disk.");
    fireEvent.click(within(banner).getByRole("button", { name: "Save (recreate)" }));
    await waitFor(() => expect(disk["a.txt"]).toBe("alpha"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("the app's own save triggers nothing (AC-M4-07)", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("alpha!");
    await act(() => store.getState().save("a.txt"));
    act(() => store.getState().checkDisk(["a.txt"]));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("file sync, review fixes (F-T-M4-04)", () => {
  const view = () => EditorView.findFromDOM(editor())!;

  it("after a reload, undo takes back the user's own edit and the caret stays (F-T-M4-04-02)", async () => {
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

  it("a reload that changes the line separator writes the new one (F-T-M4-04-10)", async () => {
    const { store, disk } = setup({ "c.txt": "a\nb" });
    act(() => store.getState().open("c.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("a\nb"));
    disk["c.txt"] = "a\r\nb\r\nc";
    act(() => store.getState().checkDisk(["c.txt"]));
    await waitFor(() => expect(text()).toBe("a\nb\nc"));
    act(() => view().dispatch({ changes: { from: view().state.doc.length, insert: "!" } }));
    expect(store.getState().docs.find((d) => d.id === "c.txt")!.text).toBe("a\r\nb\r\nc!");
  });

  it("deleted on disk: Close closes; a tab that cannot be written offers only Close (F-T-M4-04-12, -16)", async () => {
    const { store, disk } = setup({ "bin.dat": { kind: "binary", size: 3 } });
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    delete disk["a.txt"];
    act(() => store.getState().checkDisk(["a.txt"]));
    const banner = await screen.findByRole("alert");
    fireEvent.click(within(banner).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(store.getState().docs.some((d) => d.id === "a.txt")).toBe(false));
    act(() => store.getState().open("bin.dat"));
    await screen.findByText(/looks like a binary file/);
    delete disk["bin.dat"];
    act(() => store.getState().checkDisk(["bin.dat"]));
    const second = await screen.findByRole("alert");
    expect(within(second).queryByRole("button", { name: "Save (recreate)" })).toBeNull();
    expect(within(second).getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("View disk version works in the Markdown preview (F-T-M4-04-06)", async () => {
    const { store, disk } = setup({ "n.md": "# Mine" });
    act(() => store.getState().open("n.md"));
    const editable = await screen.findByRole("textbox", { name: "Preview of n.md (editable)" });
    await waitFor(() => expect(editable.querySelector("h1")?.textContent).toBe("Mine"));
    act(() => store.getState().edit("n.md", "# Mine, edited"));
    await waitFor(() => expect(editable.querySelector("h1")?.textContent).toBe("Mine, edited"));
    disk["n.md"] = "# Theirs";
    act(() => store.getState().checkDisk(["n.md"]));
    const banner = await screen.findByRole("alert");
    fireEvent.click(within(banner).getByRole("button", { name: "View disk version" }));
    // The disk version is shown read-only.
    const preview = await screen.findByRole("document", { name: "Preview of n.md" });
    await waitFor(() =>
      expect(preview.shadowRoot?.querySelector("h1")?.textContent).toBe("Theirs"),
    );
  });

  it("the confirmation focuses Cancel and gives the focus back to the button that asked (F-T-M4-04-13)", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("mine");
    disk["a.txt"] = "theirs";
    act(() => store.getState().checkDisk(["a.txt"]));
    const banner = await screen.findByRole("alert");
    const ask = within(banner).getByRole("button", { name: "Overwrite disk with mine…" });
    fireEvent.click(ask);
    const dialog = screen.getByRole("alertdialog");
    expect(banner).not.toContainElement(dialog);
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(ask).toHaveFocus();
    expect(disk["a.txt"]).toBe("theirs");
  });
});

describe("Diff mode (F14-12)", () => {
  it("every text file offers Diff; it shows Git's change, coloured by line kind", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    const diff = screen.getByRole("button", { name: "Diff" });
    fireEvent.click(diff);
    const pre = await screen.findByLabelText("Changes in a.txt");
    // Each line: its old and new numbers, then its text (T-INV-34).
    expect(pre.querySelector(".diff__line--add")?.textContent).toBe("      1+alpha\n");
    expect(pre.querySelector(".diff__line--del")?.textContent).toBe("  1    -old\n");
    expect(pre.querySelector(".diff__line--hunk")).not.toBeNull();
    // The change can be selected and copied; the tab row cannot (T-INV-13, WA-35).
    expect(pre.closest(".documents__body")).toHaveClass("selectable");
    expect(screen.getAllByRole("tab")[0]!.closest(".selectable")).toBeNull();
  });

  it("a line of the diff opens the file in Edit at that line (T-INV-34, WA-05)", async () => {
    const { store, services } = setup({ "a.txt": "zero\nalpha\nomega\n" });
    vi.mocked(services.ipc.gitDiff).mockResolvedValue({
      kind: "diff",
      text: "diff --git a/a.txt b/a.txt\n@@ -1,3 +1,3 @@\n zero\n-old\n+alpha\n omega\n",
      untracked: false,
      truncated: false,
      staged: false,
      unstaged: true,
    });
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("zero\nalpha\nomega\n"));
    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    const pre = await screen.findByLabelText("Changes in a.txt");
    expect(services.ipc.gitDiff).toHaveBeenCalledWith("p1", "a.txt", "all");
    fireEvent.doubleClick(pre.querySelector(".diff__line--add")!);
    expect(store.getState().docs[0]!.mode).toBe("edit");
    const view = EditorView.findFromDOM(editor())!;
    await waitFor(() =>
      expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(2),
    );
  });

  it("a deleted file's change opens as a view of its own, without reading the file (T-INV-33, WA-04)", async () => {
    const { store, services, ipc } = setup();
    act(() => store.getState().openView(D.gitDiffView("src/gone.ts")));
    const pre = await screen.findByLabelText("Changes in src/gone.ts");
    expect(pre.querySelector(".diff__line--del")?.textContent).toBe("  1    -old\n");
    expect(services.ipc.gitDiff).toHaveBeenCalledWith("p1", "src/gone.ts", "all");
    // The file is gone: its lines open nothing.
    expect(pre.querySelector(".diff__gutter--opens")).toBeNull();
    expect(screen.queryByRole("button", { name: /Open at line/ })).toBeNull();
    expect(ipc.fsReadFile).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: /gone\.ts \(diff\)/ })).toBeInTheDocument();
  });

  it("a commit and a history open as tabs of their own; a history row opens its commit (T-INV-36)", async () => {
    const { store, services } = setup();
    vi.mocked(services.ipc.gitHistory).mockResolvedValue({
      kind: "commits",
      commits: [{ hash: "abc12345", subject: "Fix it", author: "Ada", time: 0 }],
      more: false,
      tag: null,
    });
    act(() => store.getState().openView(D.gitHistoryView("src/a.ts")));
    expect(screen.getByRole("tab", { name: /a\.ts \(history\)/ })).toBeInTheDocument();
    const row = await screen.findByRole("button", { name: /Fix it/ });
    expect(services.ipc.gitHistory).toHaveBeenCalledWith("p1", "src/a.ts");
    fireEvent.click(row);
    expect(screen.getByRole("tab", { name: /abc12345/ })).toBeInTheDocument();
    expect(services.ipc.gitCommit).toHaveBeenCalledWith("p1", "abc12345");
    expect(await screen.findByText(/The commit abc12345 is not in this repository/)).toBeVisible();
  });
});
