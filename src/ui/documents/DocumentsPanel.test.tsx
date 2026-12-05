// T-M3-07 — Documents panel: tabs, dirty dots, mode/edit restore, close question, the editor and the panel-level
// behaviour (AC-M3-16..18). The views have files of their own (T-INV-68, DOC-26): DocumentView, HtmlView, TreeView,
// ImageView (SVG), csvAndLogViews, SaveDialog, RestoreBackupDialog, DraftRecovery; `setup` is documentsPanel.testkit.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IpcError } from "../../ipc/types";
import { undo } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { replaceAll } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import * as D from "../../state/documents";
import { editorOf, isReadOnly } from "../../test/editor";
import { editorPrefsStore } from "./editorPrefs";
import { matchShortcut } from "../shortcuts";
import { wantsTerminalFocus } from "../focusReturn";
import { applyTheme, themeStore } from "../appearance";
import { createDecisionsStore } from "../../state/decisions";
import { detailOf, entryOf } from "../../test/decisionFixtures";
import type { DecisionEntry, DecisionsSummary, DecisionsUpdate } from "../../ipc/types";
import {
  base,
  ro,
  setup,
  docTabs,
  tab,
  activeTitle,
  editor,
  text,
  type,
} from "./documentsPanel.testkit";

describe("the right panel's Documents | Settings tabs (D-095)", () => {
  it("Settings is a tab of the panel, not of the documents' row; Documents returns to the document", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    const panelTabs = within(screen.getByRole("tablist", { name: "Right panel" }));
    expect(panelTabs.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Documents",
      "Settings",
    ]);
    expect(panelTabs.getByRole("tab", { name: "Documents" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(panelTabs.getByRole("tab", { name: "Settings" }));
    expect(panelTabs.getByRole("tab", { name: "Settings" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("tablist", { name: "Open documents" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    fireEvent.click(panelTabs.getByRole("tab", { name: "Documents" }));
    expect(docTabs().map((t) => t.textContent)).toEqual(["a.txt"]);
    expect(tab("a.txt")).toHaveAttribute("aria-selected", "true");
  });
});

describe("inline blame (D-097)", () => {
  const blameShown = () => document.querySelector(".cm-inline-blame")?.textContent ?? null;

  it("shows the caret line's blame in Edit and Raw, not in View; read again after a save", async () => {
    const { store, services } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    expect(blameShown()).toBeNull();
    expect(services.ipc.gitBlame).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(blameShown()).toMatch(/^Ann, .* · Add alpha$/));
    type("alpha!");
    expect(blameShown()).toBe("Uncommitted change");
    const calls = (services.ipc.gitBlame as ReturnType<typeof vi.fn>).mock.calls.length;
    await act(() => store.getState().save(store.getState().activeId!));
    await waitFor(() =>
      expect((services.ipc.gitBlame as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(
        calls,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    expect(blameShown()).toBeNull();
  });

  it("an untracked file shows none", async () => {
    const { store } = setup();
    act(() => store.getState().open("b.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("beta"));
    await act(async () => undefined);
    expect(blameShown()).toBeNull();
  });

  it("a click on it opens the commit document (T-INV-35, WA-08)", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(blameShown()).toMatch(/^Ann,/));
    fireEvent.click(document.querySelector(".cm-inline-blame")!);
    expect(store.getState().activeId).toBe(D.viewTabId(D.commitView("abcdef12")));
  });

  it("`documents.inlineBlame` off reads no blame and shows none; on again shows it (T-INV-35, WA-08)", async () => {
    const { store, services } = setup();
    act(() => editorPrefsStore.setState({ inlineBlame: false }));
    try {
      act(() => store.getState().open("a.txt", { mode: "edit" }));
      await waitFor(() => expect(text()).toBe("alpha"));
      await act(async () => undefined);
      expect(blameShown()).toBeNull();
      expect(services.ipc.gitBlame).not.toHaveBeenCalled();
    } finally {
      act(() => editorPrefsStore.setState({ inlineBlame: true }));
    }
    await waitFor(() => expect(blameShown()).toMatch(/^Ann,/));
  });
});

describe("scroll past the end (TASK-000097)", () => {
  const padded = () =>
    document.querySelector<HTMLElement>(".cm-content")!.style.paddingBottom !== "";

  it("View and Edit scroll past the last line; `documents.scrollPastEnd` off stops it at once", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    expect(padded()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(padded()).toBe(true);
    try {
      act(() => editorPrefsStore.setState({ scrollPastEnd: false }));
      expect(padded()).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "View" }));
      expect(padded()).toBe(false);
    } finally {
      act(() => editorPrefsStore.setState({ scrollPastEnd: true }));
    }
    expect(padded()).toBe(true);
  });
});

describe("the minimap (TASK-000096)", () => {
  const minimap = () => document.querySelector(".cm-editor .cm-minimap");

  it("the Documents window's View and Edit have one; `documents.minimap` off removes it at once", async () => {
    const { store } = setup({ "c.md": "# Title" }, "", {}, "window");
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    expect(minimap()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(minimap()).not.toBeNull();
    try {
      act(() => editorPrefsStore.setState({ minimap: false }));
      expect(minimap()).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "View" }));
      expect(minimap()).toBeNull();
    } finally {
      act(() => editorPrefsStore.setState({ minimap: true }));
    }
    expect(minimap()).not.toBeNull();
    // A rendered view (the Markdown preview) is not an editor: no minimap.
    act(() => store.getState().open("c.md"));
    await waitFor(() => expect(activeTitle()).toBe("c.md"));
    expect(minimap()).toBeNull();
  });

  it("the main window's panel has none", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(minimap()).toBeNull();
  });
});

describe("DocumentsPanel", () => {
  it("shows tabs that stay open, the active one selected, a dot on dirty tabs (AC-M3-16)", async () => {
    const { store } = setup();
    act(() => {
      store.getState().open("a.txt");
      store.getState().open("b.txt");
    });
    await waitFor(() => expect(text()).toBe("beta"));
    expect(docTabs().map((t) => t.textContent)).toEqual(["a.txt", "b.txt"]);
    expect(tab("b.txt")).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("beta!");
    expect(tab("b.txt")).toHaveAccessibleName("b.txt, unsaved changes");
    expect(tab("b.txt").querySelector(".documents__dirty")).not.toBeNull();
    expect(tab("a.txt")).toHaveAccessibleName("a.txt");
  });

  it("switching tabs restores mode and unsaved edits (AC-M3-18)", async () => {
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

  it("closing a dirty tab asks Save / Discard / Cancel (AC-M3-17)", async () => {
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

  it("'Close others' from the tab menu closes every other tab", async () => {
    const { store } = setup({ "c.txt": "gamma" });
    act(() => ["a.txt", "b.txt", "c.txt"].forEach((p) => store.getState().open(p)));
    fireEvent.contextMenu(tab("b.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close others" }));
    expect(docTabs().map((t) => t.getAttribute("data-doc-id"))).toEqual(["b.txt"]);
  });

  it("JavaScript in View is formatted; As written shows the file; a go-to-line uses the lines as written (AC-M4-20)", async () => {
    const { store, disk } = setup({ "app.min.js": "a();b();", "bad.js": "@@" });
    act(() => store.getState().open("app.min.js"));
    await waitFor(() => expect(text()).toBe("a();\nb();\n"));
    expect(screen.getByRole("button", { name: "Formatted" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // The formatted lines are not the file's: no line numbers; As written has them (TASK-000101).
    const numbers = () => document.querySelector(".cm-lineNumbers");
    expect(numbers()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "As written" }));
    await waitFor(() => expect(text()).toBe("a();b();"));
    expect(numbers()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Formatted" }));
    await waitFor(() => expect(text()).toBe("a();\nb();\n"));
    expect(numbers()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(text()).toBe("a();b();"));
    expect(disk["app.min.js"]).toBe("a();b();");
    // A search hit in View: as written, at its line.
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    act(() => store.getState().open("app.min.js", { goto: { line: 1, range: [4, 7] } }));
    await waitFor(() => expect(text()).toBe("a();b();"));
    expect(screen.getByRole("button", { name: "As written" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Cannot be formatted: the code as written and a note.
    act(() => store.getState().open("bad.js"));
    expect(
      await screen.findByText(/Could not format \(line 1\): Unexpected token/),
    ).toBeInTheDocument();
    expect(text()).toBe("@@");
  });

  it("a PDF opens in the PDF view without modes; Open in browser hands it to the system; a broken one says why (AC-M4-21)", async () => {
    const { store, services } = setup({
      "doc.pdf": { kind: "image", mime: "application/pdf", size: 4 },
    });
    act(() => store.getState().open("doc.pdf"));
    expect(await screen.findByRole("toolbar", { name: "PDF" })).toBeInTheDocument();
    expect(document.querySelector(".documents__modes")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open in browser" }));
    expect(services.ipc.pageOpenExternal).toHaveBeenCalledWith("p1", "doc.pdf");
    // Four bytes are no PDF (in jsdom pdf.js cannot even start): a note instead of pages.
    expect(
      await screen.findByText(/doc\.pdf cannot be shown/, {}, { timeout: 4000 }),
    ).toBeInTheDocument();
  });

  it("Close all / to the left / to the right include the tab itself (D-066)", async () => {
    const { store } = setup({ "c.txt": "gamma", "d.txt": "delta" });
    const ids = () => docTabs().map((t) => t.getAttribute("data-doc-id"));
    act(() => ["a.txt", "b.txt", "c.txt", "d.txt"].forEach((p) => store.getState().open(p)));
    fireEvent.contextMenu(tab("c.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close all to the right" }));
    await waitFor(() => expect(ids()).toEqual(["a.txt", "b.txt"]));
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close all to the left" }));
    await waitFor(() => expect(ids()).toEqual(["b.txt"]));
    act(() => store.getState().open("c.txt"));
    fireEvent.contextMenu(tab("b.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close all" }));
    await waitFor(() => expect(docTabs()).toEqual([]));
  });

  it("Save all / to the left / to the right save the dirty tabs of that side, the tab itself included (D-066)", async () => {
    const { store, disk } = setup({ "c.txt": "gamma" });
    act(() => ["a.txt", "b.txt", "c.txt"].forEach((p) => store.getState().open(p)));
    await waitFor(() =>
      expect(store.getState().docs.every((d) => d.load.status === "loaded")).toBe(true),
    );
    act(() => ["a.txt", "b.txt", "c.txt"].forEach((p) => store.getState().edit(p, `new ${p}`)));
    fireEvent.contextMenu(tab("b.txt"));
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Save all to the right" })),
    );
    await waitFor(() => expect(disk["c.txt"]).toBe("new c.txt"));
    expect(disk["b.txt"]).toBe("new b.txt");
    expect(disk["a.txt"]).not.toBe("new a.txt");
    fireEvent.contextMenu(tab("b.txt"));
    expect(screen.getByRole("menuitem", { name: "Save all to the right" })).toBeDisabled();
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Save all to the left" })),
    );
    await waitFor(() => expect(disk["a.txt"]).toBe("new a.txt"));
    fireEvent.contextMenu(tab("a.txt"));
    expect(screen.getByRole("menuitem", { name: "Save all" })).toBeDisabled();
  });

  it("Save all writes a tab deleted on disk again, as the close questions do (F-M4-A-05)", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    delete disk["a.txt"];
    act(() => store.getState().checkDisk(["a.txt"]));
    await screen.findByText("a.txt was deleted on disk.");
    fireEvent.contextMenu(tab("a.txt"));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Save all" })));
    await waitFor(() => expect(disk["a.txt"]).toBe("alpha"));
  });

  it("text replaced from outside is not handed back, even when the editor would join it differently (F-M3-T-10)", async () => {
    // Mixed line endings: the editor writes the file's main separator, so handing the text back would differ.
    const { store } = setup({ "m.txt": "a\r\nb\nc" });
    act(() => store.getState().open("m.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toContain("a"));
    const id = store.getState().activeId!;
    act(() =>
      store.setState((st) => ({
        docs: st.docs.map((d) =>
          d.id === id && d.load.status === "loaded" && d.load.content.kind === "text"
            ? { ...d, load: { ...d.load, content: { ...d.load.content, text: "x\r\ny\nz" } } }
            : d,
        ),
      })),
    );
    await waitFor(() => expect(text()).toContain("x"));
    expect(D.isDirty(store.getState().docs.find((d) => d.id === id)!)).toBe(false);
  });

  it("Ctrl+S saves with a non-Latin layout too (physical KeyS, F-M3-T-08)", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("alpha!");
    fireEvent.keyDown(editor(), { key: "ы", code: "KeyS", ctrlKey: true });
    await waitFor(() => expect(disk["a.txt"]).toBe("alpha!"));
  });
});

describe("DocumentsPanel, review fixes (T-M3-07)", () => {
  it("the tab bar works with the keyboard (F-T-M3-07-07)", async () => {
    const { store } = setup({ "c.txt": "gamma" });
    act(() => ["a.txt", "b.txt", "c.txt"].forEach((p) => store.getState().open(p)));
    tab("c.txt").focus();
    fireEvent.keyDown(tab("c.txt"), { key: "ArrowRight" });
    expect(tab("a.txt")).toHaveAttribute("aria-selected", "true");
    expect(tab("a.txt")).toHaveFocus();
    fireEvent.keyDown(tab("a.txt"), { key: "End" });
    expect(tab("c.txt")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tab("c.txt"), { key: "Delete" });
    expect(screen.queryByRole("tab", { name: /^c\.txt/ })).toBeNull();
    fireEvent.keyDown(tab("b.txt"), { key: "F10", shiftKey: true });
    expect(screen.getByRole("menuitem", { name: "Close others" })).toBeInTheDocument();
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", tab("b.txt").id);
    // The close buttons are not inside the tabs.
    expect(within(tab("b.txt")).queryByRole("button")).toBeNull();
  });

  it("a new document takes the focus; Escape cancels the close question (F-T-M3-07-09)", async () => {
    const { store } = setup();
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    expect(editor()).toHaveFocus();
    type("x");
    act(() => void store.getState().requestClose([store.getState().activeId!]));
    const dialog = screen.getByRole("alertdialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(editor()).toHaveFocus();
  });

  it("held Ctrl+S saves once (F-T-M3-07-03)", async () => {
    const { store, ipc } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("alpha!");
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true, repeat: true });
    expect(ipc.fsWriteFile).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyDown(editor(), { key: "s", ctrlKey: true }));
    expect(ipc.fsWriteFile).toHaveBeenCalledTimes(1);
  });
});

describe("CodeMirror views (T-M3-08)", () => {
  const gutters = () => document.querySelector(".cm-lineNumbers");
  const language = () => document.querySelector<HTMLElement>(".documents__code")?.dataset.language;

  it("highlights by type and shows line numbers in View and Edit, not in the Markdown preview (AC-M3-23, -44, D-068, TASK-000101)", async () => {
    const { store } = setup({
      "main.rs": "fn main() {}\n",
      "notes.txt": "x",
      "README.md": "# Hi\n",
    });
    act(() => store.getState().open("main.rs"));
    await waitFor(() => expect(text()).toBe("fn main() {}\n"));
    expect(language()).toBe("rust");
    // View: read-only, with line numbers and the fold markers beside them (TASK-000101; D-060 had none).
    expect(screen.getByRole("button", { name: "View" })).toHaveAttribute("aria-pressed", "true");
    expect(isReadOnly("main.rs")).toBe(true);
    expect(gutters()).not.toBeNull();
    expect(document.querySelector(".cm-foldGutter")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(gutters()).not.toBeNull();
    expect(isReadOnly("main.rs")).toBe(false);
    act(() => store.getState().open("notes.txt"));
    await waitFor(() => expect(text()).toBe("x"));
    expect(language()).toBe("plain");
    expect(screen.getByRole("button", { name: "View" })).toHaveAttribute("aria-pressed", "true");
    expect(gutters()).not.toBeNull();
    act(() => store.getState().open("README.md"));
    const preview = await screen.findByRole("textbox", { name: "Preview of README.md (editable)" });
    await waitFor(() => expect(preview.querySelector("h1")?.textContent).toBe("Hi"));
    expect(screen.getByRole("button", { name: "Preview" })).toHaveAttribute("aria-pressed", "true");
    expect(gutters()).toBeNull();
    expect(screen.queryByRole("button", { name: "Raw" })).toBeNull(); // Preview / Edit only (D-068)
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(gutters()).not.toBeNull();
    expect(isReadOnly("README.md")).toBe(false);
  });

  it("writes CRLF files back as CRLF, pasted LF text included; mixed files are split on every break (F-T-M3-08-01)", async () => {
    const { store } = setup({ "crlf.txt": "a\r\nb\r\n", "mixed.txt": "a\r\nb\nc\rd" });
    const storeText = (id: string) => store.getState().docs.find((d) => d.id === id)!.text;
    act(() => store.getState().open("crlf.txt"));
    await waitFor(() => expect(text()).toBe("a\nb\n"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    act(() => {
      const view = EditorView.findFromDOM(editor())!;
      view.dispatch({ changes: { from: view.state.doc.length, insert: "x\ny" } }); // a paste from an LF clipboard
    });
    expect(storeText("crlf.txt")).toBe("a\r\nb\r\nx\r\ny");
    expect(EditorView.findFromDOM(editor())!.state.doc.lines).toBe(4);
    act(() => store.getState().open("mixed.txt"));
    await waitFor(() => expect(editorOf("mixed.txt")).toBeInTheDocument());
    expect(EditorView.findFromDOM(editorOf("mixed.txt"))!.state.doc.lines).toBe(4);
    expect(storeText("mixed.txt")).toBeNull(); // not dirty on open
  });

  it("an edit of a mixed or CR-only file keeps the other lines' breaks; undo makes it clean, also after a tab switch (T-INV-15, BUG-01)", async () => {
    const { store } = setup({ "mixed.txt": "a\r\nb\nc\r\n", "cr.log": "10%\r20%\rdone\n" });
    const storeText = (id: string) => store.getState().docs.find((d) => d.id === id)!.text;
    const viewOf = (id: string) => EditorView.findFromDOM(editorOf(id))!;
    act(() => store.getState().open("mixed.txt"));
    await waitFor(() => expect(editorOf("mixed.txt")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    act(() => viewOf("mixed.txt").dispatch({ changes: { from: 3, insert: "X" } }));
    expect(storeText("mixed.txt")).toBe("a\r\nbX\nc\r\n");
    act(() => store.getState().open("cr.log"));
    await waitFor(() => expect(editorOf("cr.log")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    act(() => viewOf("cr.log").dispatch({ changes: { from: 0, insert: "0%\n" } }));
    expect(storeText("cr.log")).toBe("0%\r10%\r20%\rdone\n"); // the new line takes the dominant CR
    act(() => void undo(viewOf("cr.log")));
    expect(storeText("cr.log")).toBeNull();
    // Back on the mixed file: the kept editor state (and its undo history) is reused.
    fireEvent.click(tab("mixed.txt"));
    await waitFor(() => expect(editorOf("mixed.txt")).toBeInTheDocument());
    act(() => void undo(viewOf("mixed.txt")));
    expect(storeText("mixed.txt")).toBeNull();
  });

  it("keeps undo history and the caret across tab switches; View is focusable (F-T-M3-08-03, -05)", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    act(() => {
      const view = EditorView.findFromDOM(editor())!;
      view.dispatch({ changes: { from: 5, insert: "!" }, selection: { anchor: 6 } });
    });
    act(() => store.getState().open("b.txt"));
    await waitFor(() => expect(text()).toBe("beta"));
    expect(editor()).toHaveAttribute("contenteditable", "true"); // View: read-only, still focusable
    expect(isReadOnly("b.txt")).toBe(true);
    fireEvent.click(tab("a.txt"));
    const view = EditorView.findFromDOM(editor())!;
    expect(view.state.selection.main.head).toBe(6);
    act(() => void undo(view));
    expect(text()).toBe("alpha");
  });

  it("highlights tokens in View (AC-M3-23, F-T-M3-08-04)", async () => {
    const { store } = setup({ "main.rs": "fn main() { let x = 1; }\n" });
    act(() => store.getState().open("main.rs"));
    await waitFor(() => expect(text()).toBe("fn main() { let x = 1; }\n"));
    const view = EditorView.findFromDOM(editor())!;
    expect(syntaxTree(view.state).length).toBeGreaterThan(0);
    expect(editor().querySelectorAll(".cm-line span[class]").length).toBeGreaterThan(0);
  });

  it("opens at a line with the range selected, in UTF-16 units (REQ-DOC-17)", async () => {
    const { store } = setup({ "a.txt": "first\nå😀 needle\n" });
    act(() => store.getState().open("a.txt", { goto: { line: 2, range: [4, 10] } }));
    await waitFor(() => expect(text()).toBe("first\nå😀 needle\n"));
    await waitFor(() => {
      const view = EditorView.findFromDOM(editor())!;
      const sel = view.state.selection.main;
      expect(view.state.sliceDoc(sel.from, sel.to)).toBe("needle");
    });
    expect(store.getState().docs[0]!.goto).toBeNull();
  });
});

describe("Markdown preview (T-M3-09)", () => {
  const previewOf = async (title: string) => {
    const el = await screen.findByRole("document", { name: `Preview of ${title}` });
    await waitFor(() => expect(el.shadowRoot?.querySelector("article.md")).not.toBeNull());
    return el.shadowRoot!;
  };

  it("opens Markdown in Preview; links open on click only; relative .md links open in Documents (AC-M3-19, -21)", async () => {
    const { store, services } = setup({
      "docs/a.md": ro(
        "# A\n\n[web](https://example.com) [js](javascript:alert(1)) [next](b.md) [top](#a)\n",
      ),
      "docs/b.md": ro("# B\n"),
    });
    act(() => store.getState().open("docs/a.md"));
    const doc = await previewOf("a.md");
    const links = [...doc.querySelectorAll("a")];
    // The javascript: link is not a link at all (markdown-it refuses it; it stays text).
    expect(links.map((a) => a.textContent)).toEqual(["web", "next", "top"]);
    expect(services.ipc.openUrl).not.toHaveBeenCalled(); // nothing opens by itself
    fireEvent.click(links[0]!);
    expect(services.ipc.openUrl).toHaveBeenCalledWith("https://example.com");
    fireEvent.click(links[1]!);
    await waitFor(() => expect(tab("b.md")).toHaveAttribute("aria-selected", "true"));
  });

  it("a read-only preview shows task boxes disabled; its text can be selected", async () => {
    const { store } = setup({ "todo.md": ro("# Todo\n\n- [ ] first\n- [x] second\n") });
    act(() => store.getState().open("todo.md"));
    const doc = await previewOf("todo.md");
    expect(doc.querySelector("style")!.textContent).toContain("user-select: text");
    const boxes = doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    expect([...boxes].map((b) => [b.disabled, b.checked])).toEqual([
      [true, false],
      [true, true],
    ]);
  });

  it("a link that is not followed says why (T-M4-07)", async () => {
    const { store, services } = setup({ "docs/a.md": ro("[up](../../outside.md)\n") });
    act(() => store.getState().open("docs/a.md"));
    const doc = await previewOf("a.md");
    fireEvent.click(doc.querySelector("a")!);
    expect(services.notify).toHaveBeenCalledWith(
      "Could not follow the link: it points outside the project",
    );
  });

  it("shows project images from the backend and remote ones as placeholders (AC-M3-21)", async () => {
    const { store, services } = setup({
      "a.md": ro("![logo](logo.png) ![r](https://e.com/x.png)\n"),
    });
    const createObjectURL = vi.fn(() => "blob:kodare/1");
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = vi.fn();
    act(() => store.getState().open("a.md"));
    const doc = await previewOf("a.md");
    await waitFor(() =>
      expect(doc.querySelector("img")?.getAttribute("src")).toBe("blob:kodare/1"),
    );
    expect(services.ipc.fsReadImage).toHaveBeenCalledWith("p1", "logo.png");
    expect(doc.querySelector(".md-remote-image")?.textContent).toContain("https://e.com/x.png");
    expect(doc.querySelectorAll("img")).toHaveLength(1);
  });

  it("a large document shows its preview only when asked (F-M3-R-01)", async () => {
    const big = "# Big\n\n" + "text ".repeat(220_000); // > 1 MB
    const { store } = setup({ "big.md": big });
    act(() => store.getState().open("big.md"));
    expect(await screen.findByText(/big\.md is large/)).toBeInTheDocument();
    expect(screen.queryByRole("document", { name: "Preview of big.md" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show preview anyway" }));
    const doc = await previewOf("big.md");
    expect(doc.querySelector("h1")?.textContent).toBe("Big");
  });

  it("an image used many times is read once (F-M3-S-01)", async () => {
    const { store, services } = setup({ "a.md": ro("![a](p.png) ![b](p.png) ![c](p.png)\n") });
    URL.createObjectURL = vi.fn(() => "blob:kodare/p");
    URL.revokeObjectURL = vi.fn();
    act(() => store.getState().open("a.md"));
    const doc = await previewOf("a.md");
    await waitFor(() =>
      expect([...doc.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual([
        "blob:kodare/p",
        "blob:kodare/p",
        "blob:kodare/p",
      ]),
    );
    expect(services.ipc.fsReadImage).toHaveBeenCalledTimes(1);
  });

  it("the outline lists the headings and jumps to them (AC-M3-20)", async () => {
    const { store } = setup({ "a.md": ro("# One\n\n## Two\n") });
    act(() => store.getState().open("a.md"));
    const doc = await previewOf("a.md");
    const target = doc.getElementById("two")!;
    target.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByRole("button", { name: "Outline" }));
    const nav = screen.getByRole("navigation", { name: "Outline" });
    fireEvent.click(within(nav).getByRole("button", { name: "Two" }));
    expect(target.scrollIntoView).toHaveBeenCalled();
    // The focus follows the jump (F-T-M3-09-11).
    expect(doc.activeElement).toBe(target);
    expect(screen.getByRole("button", { name: "Outline" })).toHaveAttribute(
      "aria-controls",
      nav.id,
    );
  });

  it("WebKit's own menu is suppressed on links and images, not on text (F-T-M3-09-01)", async () => {
    const { store } = setup({ "a.md": ro("Text [web](https://example.com)\n") });
    act(() => store.getState().open("a.md"));
    const doc = await previewOf("a.md");
    expect(fireEvent.contextMenu(doc.querySelector("a")!)).toBe(false); // default prevented
    expect(fireEvent.contextMenu(doc.querySelector("p")!)).toBe(true);
  });

  it("a missing image shows a note; blob URLs are revoked when the preview goes (F-T-M3-09-05)", async () => {
    const { store, services } = setup({ "a.md": ro("![logo](logo.png) ![gone](gone.png)\n") });
    vi.mocked(services.ipc.fsReadImage).mockImplementation(async (_p: string, path: string) => {
      if (path === "gone.png") throw { kind: "NotFound", message: "no" };
      return new ArrayBuffer(4);
    });
    URL.createObjectURL = vi.fn(() => "blob:kodare/2");
    const revoke = vi.fn();
    URL.revokeObjectURL = revoke;
    act(() => store.getState().open("a.md"));
    const doc = await previewOf("a.md");
    await waitFor(() =>
      expect(doc.querySelector(".md-blocked-image")?.textContent).toBe(
        "[image not found: gone.png]",
      ),
    );
    await waitFor(() =>
      expect(doc.querySelector("img")?.getAttribute("src")).toBe("blob:kodare/2"),
    );
    await act(() => store.getState().requestClose(["a.md"]));
    expect(revoke).toHaveBeenCalledWith("blob:kodare/2");
  });
});

describe("editor states follow the tab (F-T-M4-01-01)", () => {
  it("undo survives Save As of an untitled document and a later rename", async () => {
    const { store } = setup();
    act(() => store.getState().newUntitled());
    await waitFor(() => expect(text()).toBe(""));
    type("one two");
    const id = store.getState().activeId!;
    await act(() => store.getState().saveAsPath(id, "n.txt"));
    await waitFor(() => expect(activeTitle()).toBe("n.txt"));
    act(() => store.getState().pathMoved("n.txt", "m.txt"));
    await waitFor(() => expect(activeTitle()).toBe("m.txt"));
    act(() => void undo(EditorView.findFromDOM(editor())!));
    expect(text()).toBe("");
  });
});

describe("editor states outlive the panel (F-M3-A-04)", () => {
  it("undo survives hiding Documents and a rename", async () => {
    const { store, remount } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("alpha!");
    remount();
    await waitFor(() => expect(text()).toBe("alpha!"));
    act(() => store.getState().pathMoved("a.txt", "b2.txt"));
    await waitFor(() => expect(activeTitle()).toBe("b2.txt"));
    const view = EditorView.findFromDOM(editor())!;
    act(() => void undo(view));
    expect(text()).toBe("alpha");
  });
});

describe("DocumentsPanel preview tabs (T-M4-10, AC-M4-16)", () => {
  it("shows the preview tab in italics; a double click, Keep open or typing keeps it", async () => {
    const { store } = setup({ "c.txt": "gamma", "d.txt": "delta" });
    act(() => store.getState().open("a.txt", { preview: true }));
    await waitFor(() => expect(text()).toBe("alpha"));
    expect(tab("a.txt")).toHaveAccessibleName("a.txt, preview");
    expect(tab("a.txt").parentElement).toHaveClass("documents__tab--preview");
    act(() => store.getState().open("b.txt", { preview: true }));
    await waitFor(() => expect(text()).toBe("beta"));
    expect(docTabs().map((t) => t.textContent)).toEqual(["b.txt"]);
    // A double click on the tab keeps it.
    fireEvent.doubleClick(tab("b.txt"));
    expect(tab("b.txt")).toHaveAccessibleName("b.txt");
    expect(tab("b.txt").parentElement).not.toHaveClass("documents__tab--preview");
    // Keep open from the tab's menu.
    act(() => store.getState().open("a.txt", { preview: true }));
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Keep open" }));
    expect(tab("a.txt")).toHaveAccessibleName("a.txt");
    // Enter on a preview tab keeps it (F-T-M4-10-03).
    act(() => store.getState().open("d.txt", { preview: true }));
    fireEvent.keyDown(tab("d.txt"), { key: "Enter" });
    expect(tab("d.txt")).toHaveAccessibleName("d.txt");
    // Typing keeps it.
    act(() => store.getState().open("c.txt", { preview: true, mode: "edit" }));
    await waitFor(() => expect(text()).toBe("gamma"));
    type("gamma!");
    expect(tab("c.txt")).toHaveAccessibleName("c.txt, unsaved changes");
    expect(store.getState().docs.map((d) => d.preview)).toEqual([false, false, false, false]);
  });

  it("keystrokes a preview's view still holds keep it when another preview opens (F-T-M4-10-02)", () => {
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

describe("decision tabs (T-M7-01)", () => {
  const entry = (status: DecisionEntry["status"], title: string | null): DecisionEntry =>
    entryOf(detailOf(), { status, title });
  const summary = (
    revision: number,
    entries: DecisionEntry[],
    unavailable: DecisionsSummary["unavailable"] = null,
  ) => ({ revision, unavailable, counts: {}, entries }) as unknown as DecisionsSummary;

  function decisionsDouble(first: DecisionsSummary) {
    let push!: (u: DecisionsUpdate) => void;
    const decisions = createDecisionsStore({
      listen: async (onUpdate) => void (push = onUpdate),
      list: async () => first,
      show: async (_id, decisionId) => detailOf({ id: decisionId, revision: 9 }),
    });
    return { decisions, push: (s: DecisionsSummary) => act(() => push({ id: "p1", summary: s })) };
  }

  it("shows the decision's title and status, follows changes, and says when it is gone", async () => {
    const { decisions, push } = decisionsDouble(summary(1, [entry("pending", "Which database?")]));
    await decisions.getState().start();
    decisions.getState().track("p1");
    const { store } = setup({}, "", { decisions });
    act(() => store.getState().openView(D.decisionViewOf("DEC-000012")));
    const t = await screen.findByRole("tab", {
      name: "DEC-000012 · Which database?, waiting for you",
    });
    expect(t.querySelector(".documents__decision--pending")).not.toBeNull();
    expect(t).toHaveAttribute("data-doc-id", "/view/decision:DEC-000012");
    const body = screen.getByRole("region", { name: "Decision DEC-000012" });
    expect(body).toHaveTextContent("Waiting for you");
    expect(body).toHaveTextContent("Blocking work");
    await waitFor(() => expect(body).toHaveTextContent("The questions (4)"));

    push(summary(2, [entry("answered", "Which database?")]));
    expect(t).toHaveAccessibleName("DEC-000012 · Which database?, answered");
    expect(t.querySelector(".documents__decision--answered")).not.toBeNull();
    expect(body).toHaveTextContent("Answered");

    // The file went: the tab stays and says so.
    push(summary(3, []));
    expect(t).toHaveAccessibleName("DEC-000012, no longer exists");
    expect(body).toHaveTextContent("This decision no longer exists in decisions/.");
  });

  it("without a decisions folder the tab says how to create one", async () => {
    const { decisions } = decisionsDouble(summary(1, [], { reason: "noFolder", detail: null }));
    await decisions.getState().start();
    decisions.getState().track("p1");
    const { store } = setup({}, "", { decisions });
    act(() => store.getState().openView(D.decisionViewOf("DEC-000012")));
    const body = await screen.findByRole("region", { name: "Decision DEC-000012" });
    await waitFor(() => expect(body).toHaveTextContent("has no decisions/ folder yet"));
    expect(body).toHaveTextContent("Create folders in Settings › Project › AI workspace");
  });

  it("a read-only file stays read-only until Edit anyway, asked once per tab (T-INV-04, DOC-15)", async () => {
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
    expect(note).toHaveTextContent("locked.txt is read-only on disk");
    expect(isReadOnly("locked.txt")).toBe(true);
    fireEvent.click(within(note).getByRole("button", { name: "Edit anyway" }));
    expect(screen.queryByRole("note")).toBeNull();
    expect(isReadOnly("locked.txt")).toBe(false);
    // Asked once per tab: a reload of the same tab does not ask again.
    act(() => store.getState().open("locked.txt", { mode: "view" }));
    act(() => store.getState().open("locked.txt", { mode: "edit" }));
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("a decision protocol file opens read-only with a note and a way to its decision view (T-M6-08, F-M6-03)", async () => {
    const { decisions } = decisionsDouble(summary(1, [entry("pending", "Which database?")]));
    await decisions.getState().start();
    decisions.getState().track("p1");
    const yaml = "schema_version: 1\nid: DEC-000012\n";
    const { store } = setup(
      {
        "workspace/decisions/DEC-000012.decision.yaml": {
          kind: "text",
          text: yaml,
          editable: false,
          baseline: base(yaml.length),
          decision: "DEC-000012",
        },
        "workspace/decisions/README.md": "# Decisions\n",
      },
      "",
      { decisions },
    );
    act(() => store.getState().open("workspace/decisions/DEC-000012.decision.yaml"));
    const note = await screen.findByRole("note");
    expect(note).toHaveTextContent(
      "Read-only: decision files are written only by Claude Code and Kodare's decision view; they are never changed.",
    );
    // It opens in the tree (still parsed although read-only); Edit is off and says why.
    expect(await screen.findByText('"DEC-000012"')).toBeInTheDocument();
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit).toBeDisabled();
    expect(edit).toHaveAttribute(
      "title",
      "Decision files are read-only: answer in the decision view",
    );
    // Asked for at a line (e.g. from search), the text is shown read-only.
    act(() =>
      store.getState().open("workspace/decisions/DEC-000012.decision.yaml", {
        mode: "edit",
        goto: { line: 2 },
      }),
    );
    await waitFor(() => expect(editor()).toBeTruthy());
    expect(isReadOnly(activeTitle())).toBe(true);
    fireEvent.click(
      within(note).getByRole("button", { name: "Open DEC-000012 in the decision view" }),
    );
    await waitFor(() =>
      expect(store.getState().activeId).toContain(D.decisionViewOf("DEC-000012")),
    );
    expect(await screen.findByRole("region", { name: "Decision DEC-000012" })).toBeInTheDocument();

    // The README next to it stays editable and has no note.
    act(() => store.getState().open("workspace/decisions/README.md", { mode: "edit" }));
    await waitFor(() => expect(activeTitle()).toBe("README.md"));
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("find, replace and go to line in documents (T-INV-18, DOC-01, D-197)", () => {
  const key = (target: Element, k: string, extra: Partial<KeyboardEventInit> = {}) =>
    fireEvent.keyDown(target, {
      key: k,
      code: /^[a-z]$/.test(k) ? `Key${k.toUpperCase()}` : k,
      ...extra,
    });
  const panel = () => screen.queryByRole("search", { name: "Find in document" });
  const findField = () => screen.getByRole("textbox", { name: "Find" });
  const replaceField = () => screen.queryByRole("textbox", { name: "Replace with" });
  const status = () => within(panel()!).getByRole("status").textContent;
  const selected = () => {
    const view = EditorView.findFromDOM(editor())!;
    const sel = view.state.selection.main;
    return {
      line: view.state.doc.lineAt(sel.from).number,
      text: view.state.sliceDoc(sel.from, sel.to),
    };
  };
  const query = (value: string) => fireEvent.input(findField(), { target: { value } });

  it("Ctrl+F finds in View (read-only, no replace); F3 / Shift+F3 / Enter step; Escape returns to the text", async () => {
    const { store } = setup({ "a.txt": "one cat\ntwo\nthree cat\n" });
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("one cat\ntwo\nthree cat\n"));
    expect(isReadOnly("a.txt")).toBe(true);
    key(editor(), "f", { ctrlKey: true });
    expect(panel()).not.toBeNull();
    expect(findField()).toHaveFocus();
    expect(replaceField()).toBeNull(); // read-only: find only
    query("cat");
    expect(status()).toBe("2 matches");
    key(findField(), "Enter");
    expect(selected()).toEqual({ line: 1, text: "cat" });
    expect(status()).toBe("1 of 2");
    key(findField(), "F3");
    expect(selected()).toEqual({ line: 3, text: "cat" });
    expect(status()).toBe("2 of 2");
    key(findField(), "F3", { shiftKey: true });
    expect(selected()).toEqual({ line: 1, text: "cat" });
    // F3 from the text itself too; then case, regexp and no-match states.
    act(() => editor().focus());
    key(editor(), "F3");
    expect(selected().line).toBe(3);
    query("CAT");
    expect(status()).toBe("2 of 2");
    fireEvent.click(within(panel()!).getByRole("checkbox", { name: "Match case" }));
    expect(status()).toBe("No matches");
    fireEvent.click(within(panel()!).getByRole("checkbox", { name: "Regexp" }));
    query("(");
    expect(status()).toBe("Invalid regular expression");
    key(findField(), "Escape");
    expect(panel()).toBeNull();
    expect(editor()).toHaveFocus();
    expect(text()).toBe("one cat\ntwo\nthree cat\n");
  });

  it("Ctrl+H replaces in Edit; Replace all keeps a CRLF file's line breaks (lineBreaks.ts)", async () => {
    const { store } = setup({ "crlf.txt": "a x\r\nb x\r\nc\r\n" });
    const storeText = () => store.getState().docs.find((d) => d.title === "crlf.txt")!.text;
    act(() => store.getState().open("crlf.txt"));
    await waitFor(() => expect(text()).toBe("a x\nb x\nc\n"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    key(editor(), "h", { ctrlKey: true });
    expect(replaceField()).toHaveFocus();
    query("x");
    // "\n" as typed in the field is a line break (CodeMirror's replace syntax).
    fireEvent.input(replaceField()!, { target: { value: "y\\nz" } });
    // Enter in the replace field: the first press selects the next match, the second replaces it.
    key(replaceField()!, "Enter");
    key(replaceField()!, "Enter");
    expect(storeText()).toBe("a y\r\nz\r\nb x\r\nc\r\n");
    fireEvent.click(within(panel()!).getByRole("button", { name: "Replace all" }));
    expect(storeText()).toBe("a y\r\nz\r\nb y\r\nz\r\nc\r\n");
    expect(status()).toBe("No matches");
    act(() => void undo(EditorView.findFromDOM(editor())!));
    expect(storeText()).toBe("a y\r\nz\r\nb x\r\nc\r\n");
  });

  it("a file read-only on disk finds but does not replace until Edit anyway (T-INV-04 lock)", async () => {
    const { store } = setup({
      "locked.txt": {
        kind: "text",
        text: "keep keep",
        editable: true,
        baseline: base(9),
        readOnly: true,
      },
    });
    act(() => store.getState().open("locked.txt", { mode: "edit" }));
    const note = await screen.findByRole("note");
    key(editor(), "h", { ctrlKey: true });
    expect(panel()).not.toBeNull();
    expect(findField()).toHaveFocus();
    expect(replaceField()).toBeNull();
    query("keep");
    expect(status()).toBe("2 matches");
    act(() => void replaceAll(EditorView.findFromDOM(editor())!));
    expect(text()).toBe("keep keep");
    // Edit anyway with the panel open: replacing appears; back in View it is hidden again.
    fireEvent.click(within(note).getByRole("button", { name: "Edit anyway" }));
    expect(replaceField()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    expect(replaceField()).toBeNull();
  });

  it("Ctrl+G goes to a line in the Markdown edit view; Ctrl+F replaces there", async () => {
    const { store } = setup({ "README.md": "# A\n\nb\n\nc\n" });
    act(() => store.getState().open("README.md", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("# A\n\nb\n\nc\n"));
    expect(isReadOnly("README.md")).toBe(false);
    key(editor(), "g", { ctrlKey: true });
    // CodeMirror's dialog focuses its field with select(), which jsdom does not count as focus.
    const line = screen.getByRole("textbox", { name: /Go to line/ });
    expect(line).toHaveValue("1");
    fireEvent.input(line, { target: { value: "5" } });
    key(line, "Enter", { keyCode: 13 }); // the dialog reads keyCode
    await waitFor(() => expect(selected().line).toBe(5));
    expect(screen.queryByRole("textbox", { name: /Go to line/ })).toBeNull();
    key(editor(), "f", { ctrlKey: true });
    expect(panel()).not.toBeNull();
    expect(replaceField()).not.toBeNull();
  });

  it("the editor keys are no global shortcuts and act only in an editor; a click on the panel keeps the focus", async () => {
    const press = (k: string, code?: string) => ({
      key: k,
      code,
      ctrlKey: k.length === 1,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    });
    for (const k of ["f", "h", "g"])
      expect(matchShortcut(press(k, `Key${k.toUpperCase()}`))).toBeNull();
    expect(matchShortcut(press("F3"))).toBeNull();
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    // Outside a document editor the keys are not taken (not prevented).
    expect(key(document.body, "f", { ctrlKey: true })).toBe(true);
    expect(panel()).toBeNull();
    key(editor(), "f", { ctrlKey: true });
    const next = within(panel()!).getByRole("button", { name: "Next" });
    act(() => next.focus());
    expect(wantsTerminalFocus(next, next)).toBe(false);
  });
});

describe("tab icons follow the theme (T-THEME-d, TH-04)", () => {
  it("a drawn tab icon is redrawn in the new theme's colours", async () => {
    const root = document.documentElement;
    const style = document.createElement("style");
    style.textContent =
      ":root { --icon-decision: rgb(1, 2, 3); }" +
      ':root[data-theme="light"] { --icon-decision: rgb(4, 5, 6); }';
    document.head.append(style);
    try {
      const { store } = setup();
      act(() => store.getState().openView(D.decisionViewOf("DEC-000012")));
      const tabEl = await waitFor(() => {
        const t = document.querySelector('[data-doc-id="/view/decision:DEC-000012"]');
        expect(t).not.toBeNull();
        return t!;
      });
      const icon = () =>
        decodeURIComponent(tabEl.querySelector<HTMLImageElement>(".documents__icon")!.src);
      expect(icon()).toContain("rgb(1, 2, 3)");
      act(() => applyTheme("light", root, themeStore));
      expect(icon()).toContain("rgb(4, 5, 6)");
    } finally {
      style.remove();
      act(() => applyTheme("dark", root, themeStore));
    }
  });
});

describe("safety of work (T-INV-65)", () => {
  it("Ctrl+Alt+S opens Save as… at the file's folder and name; the tab follows the new file (DOC-16)", async () => {
    const { store, disk } = setup({ "docs/a.txt": "alpha" });
    act(() => store.getState().open("docs/a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("alpha!");
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true, altKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Save a.txt as" });
    const name = within(dialog).getByRole("textbox", { name: "File name" });
    expect(name).toHaveFocus();
    expect(name).toHaveValue("a.txt");
    // The stem is selected: typing renames and keeps the extension.
    expect([
      (name as HTMLInputElement).selectionStart,
      (name as HTMLInputElement).selectionEnd,
    ]).toEqual([0, 1]);
    await waitFor(() =>
      expect(within(dialog).getByRole("treeitem", { name: "docs" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    // Its own name exists: nothing is overwritten.
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Save" })));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "A file named a.txt already exists",
    );
    fireEvent.change(name, { target: { value: "b.txt" } });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Save" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(disk["docs/b.txt"]).toBe("alpha!");
    expect(disk["docs/a.txt"]).toBe("alpha");
    expect(tab("b.txt")).toHaveAttribute("aria-selected", "true");
    expect(docTabs().map((t) => t.getAttribute("data-doc-id"))).toEqual(["docs/b.txt"]);
  });

  it("a failed save says why in the tab and offers Save as…; the tab menu has it too (DOC-16)", async () => {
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
    const dialog = await screen.findByRole("dialog", { name: "Save a.txt as" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Save as…" }));
    expect(await screen.findByRole("dialog", { name: "Save a.txt as" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    // Dismissed: gone until the next failure.
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("a conflict can be compared: the disk's lines against mine, and a line opens my text there (DOC-17)", async () => {
    const { store, disk } = setup({ "c.txt": "one\ntwo\nthree\n" });
    act(() => store.getState().open("c.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("one\ntwo\nthree\n"));
    act(() => store.getState().edit("c.txt", "one\nTWO\nthree\n"));
    disk["c.txt"] = "one\n2\nthree\n";
    act(() => store.getState().checkDisk(["c.txt"]));
    const banner = await screen.findByRole("alert");
    const compare = within(banner).getByRole("button", { name: "Compare" });
    expect(compare).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(compare);
    expect(compare).toHaveAttribute("aria-pressed", "true");
    const list = screen.getByRole("listbox", {
      name: "Differences between c.txt on disk and your version",
    });
    const lines = within(list)
      .getAllByRole("option")
      .map((o) => o.textContent!.replace(/^[\s\d]+/, "").trimEnd());
    expect(lines).toEqual(["@@ -1,3 +1,3 @@", "one", "-2", "+TWO", "three"]);
    expect(
      screen.getByText(/The file on disk now \(−\) against your unsaved version/),
    ).toBeInTheDocument();
    // Saving stays blocked until the user chooses.
    expect(await act(() => store.getState().save("c.txt"))).toBe("conflict");
    // A line opens my text at it, and the comparison ends.
    fireEvent.doubleClick(within(list).getAllByRole("option")[3]!);
    await waitFor(() => expect(text()).toBe("one\nTWO\nthree\n"));
    expect(store.getState().docs[0]!.compare).toBeFalsy();
    // Compare again, then Close comparison.
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Compare" }));
    fireEvent.click(screen.getByRole("button", { name: "Close comparison" }));
    await waitFor(() => expect(text()).toBe("one\nTWO\nthree\n"));
  });

  it("Reload from disk re-checks the tab: a change shows, no change is said (DOC-28)", async () => {
    const { store, disk, services } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Reload from disk" }));
    await waitFor(() =>
      expect(services.notify).toHaveBeenCalledWith("a.txt is the same as on disk.", "info"),
    );
    disk["a.txt"] = "alpha, changed";
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Reload from disk" }));
    await waitFor(() => expect(text()).toBe("alpha, changed"));
    expect(screen.getByRole("status")).toHaveTextContent("Reloaded from disk");
    expect(services.notify).toHaveBeenCalledTimes(1);
    // Compare with disk is offered while the tab holds unsaved changes.
    fireEvent.contextMenu(tab("a.txt"));
    expect(screen.getByRole("menuitem", { name: "Compare with disk" })).toBeDisabled();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    act(() => store.getState().edit("a.txt", "alpha, changed!"));
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Compare with disk" }));
    expect(
      within(screen.getByRole("listbox", { name: /^Differences between a.txt/ }))
        .getAllByRole("option")
        .map((o) => o.textContent!.replace(/^[\s\d]+/, "").trimEnd()),
    ).toEqual([
      "@@ -1,1 +1,1 @@",
      "-alpha, changed",
      "\\ No newline at end of file",
      "+alpha, changed!",
      "\\ No newline at end of file",
    ]);
  });
});

describe("editing basics (T-INV-61)", () => {
  const editorBar = () => screen.getByRole("group", { name: "Editor" });
  const wrapButton = () => within(editorBar()).getByRole("button", { name: "Wrap" });
  const wrapping = () => editor().classList.contains("cm-lineWrapping");

  it("Wrap: on for text, off for code, per tab, kept while the panel is hidden", async () => {
    const { store, remount } = setup({ "m.ts": "const a = 1;\n" });
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    expect(wrapButton()).toHaveAttribute("aria-pressed", "true");
    expect(wrapping()).toBe(true);
    act(() => store.getState().open("m.ts"));
    await waitFor(() => expect(text()).toBe("const a = 1;\n"));
    expect(wrapButton()).toHaveAttribute("aria-pressed", "false");
    expect(wrapping()).toBe(false);
    fireEvent.click(wrapButton());
    expect(wrapButton()).toHaveAttribute("aria-pressed", "true");
    expect(wrapping()).toBe(true);
    remount();
    await waitFor(() => expect(text()).toBe("const a = 1;\n"));
    expect(wrapButton()).toHaveAttribute("aria-pressed", "true");
    expect(wrapping()).toBe(true);
  });

  it("shows the indentation Tab uses in Edit only, and no editor switches outside the editor", async () => {
    const { store } = setup({
      "s.py": "def a():\n  if x:\n    y()\n",
      "t.csv": "a,b\n1,2\n",
    });
    act(() => store.getState().open("s.py"));
    await waitFor(() => expect(text()).toBe("def a():\n  if x:\n    y()\n"));
    expect(within(editorBar()).queryByText(/^Spaces/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(within(editorBar()).getByText("Spaces: 2")).toBeInTheDocument();
    act(() => store.getState().open("t.csv"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Table" })).toBeInTheDocument());
    expect(screen.queryByRole("group", { name: "Editor" })).toBeNull();
  });
});
