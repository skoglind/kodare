// T-INV-64 — the documents' tab row: the document keys while Documents has the focus (DOC-09, D-197), folder hints
// for same-named tabs (DOC-10), reordering, reopening and the list of open tabs (DOC-11), and the menu and mode
// fixes (DOC-13).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Baseline, FileContent, WriteOutcome } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createDocumentsStore } from "../../state/documentsStore";
import { editorOf, typeText } from "../../test/editor";
import { matchDocumentShortcut, matchShortcut, setShortcutOverrides } from "../shortcuts";
import * as D from "../../state/documents";
import { DocumentsPanel } from "./DocumentsPanel";
import type { DocumentsServices } from "./DocumentsHost";

const base = (n: number): Baseline => ({ mtimeNs: String(n), size: n, sha256: `h${n}` });

function setup(files: Record<string, string> = {}, extra: Partial<DocumentsServices> = {}) {
  const disk: Record<string, string> = { "a.txt": "alpha", "b.txt": "beta", ...files };
  const ipc = {
    fsReadFile: vi.fn(async (_id: string, path: string): Promise<FileContent> => {
      const f = disk[path];
      if (f === undefined) throw new IpcError("NotFound", `${path} does not exist`);
      return { kind: "text", text: f, editable: true, baseline: base(f.length) };
    }),
    fsWriteFile: vi.fn(
      async (_id: string, path: string, content: string): Promise<WriteOutcome> => {
        disk[path] = content;
        return { kind: "saved", baseline: base(content.length) };
      },
    ),
  };
  const services = {
    ipc: {
      fsListDir: vi.fn(async () => ({ entries: [], limited: false })),
      fsReadImage: vi.fn(async () => new ArrayBuffer(4)),
      openUrl: vi.fn(async () => undefined),
      clipboardWrite: vi.fn(async () => undefined),
      fsBackups: vi.fn(async () => []),
      fsBackupRead: vi.fn(async () => ""),
      pageToken: vi.fn(async () => "tok"),
      pageOpenExternal: vi.fn(async () => undefined),
      gitDiff: vi.fn(async () => ({ kind: "notRepository" })),
      gitBlame: vi.fn(async () => ({ kind: "unavailable" })),
      gitCommit: vi.fn(async () => ({ kind: "notFound" })),
      gitCommitDiff: vi.fn(async () => ({ kind: "notFound" })),
      gitHistory: vi.fn(async () => ({ kind: "notRepository" })),
    },
    notify: vi.fn(),
    explorerFolder: () => "",
    ...extra,
  } as unknown as DocumentsServices;
  const store = createDocumentsStore("p1", ipc, vi.fn());
  render(<DocumentsPanel projectId="p1" store={store} services={services} />);
  const s = () => store.getState();
  const open = async (...paths: string[]) => {
    for (const p of paths) act(() => s().open(p));
    await waitFor(() => expect(s().docs.every((d) => d.load.status !== "loading")).toBe(true));
  };
  return { store, s, disk, ipc, open };
}

const row = () => within(screen.getByRole("tablist", { name: "Open documents" }));
const titles = () =>
  row()
    .getAllByRole("tab")
    .map((t) => t.getAttribute("aria-label"));
const tabOf = (name: string) => row().getByRole("tab", { name: new RegExp(`^${name}`) });
const key = (el: Element, init: KeyboardEventInit) =>
  act(() => void fireEvent.keyDown(el, { bubbles: true, cancelable: true, ...init }));

afterEach(() => act(() => setShortcutOverrides({})));

describe("the document keys (T-INV-64, DOC-09, D-197)", () => {
  it("are the documents' own: the window's shortcuts never take them, so a terminal keeps them", () => {
    const like = { key: "w", code: "KeyW", ctrlKey: true, shiftKey: false, altKey: false };
    expect(matchShortcut({ ...like, metaKey: false })).toBeNull();
    expect(matchDocumentShortcut({ ...like, metaKey: false })).toBe("closeDocument");
    const pageDown = { key: "PageDown", ctrlKey: true, shiftKey: false, altKey: false };
    expect(matchDocumentShortcut({ ...pageDown, metaKey: false })).toBe("nextDocument");
    expect(matchShortcut({ ...pageDown, shiftKey: true, metaKey: false })).toBe("nextProject");
    expect(matchDocumentShortcut({ ...pageDown, shiftKey: true, metaKey: false })).toBeNull();
  });

  it("Ctrl+PageDown / PageUp switch tabs from the document and from a tab, round the row", async () => {
    const { s, open } = setup();
    await open("a.txt", "b.txt");
    act(() => s().setMode("b.txt", "edit"));
    key(editorOf("b.txt"), { key: "PageDown", ctrlKey: true });
    expect(s().activeId).toBe("a.txt");
    // From the document: the next document's view takes the focus.
    await waitFor(() => expect(document.activeElement).toBe(editorOf("a.txt")));
    tabOf("a.txt").focus();
    key(tabOf("a.txt"), { key: "PageUp", ctrlKey: true });
    expect(s().activeId).toBe("b.txt");
    // From a tab, the next tab takes the focus.
    await waitFor(() => expect(document.activeElement).toBe(tabOf("b.txt")));
    // Held down, it repeats.
    key(tabOf("b.txt"), { key: "PageDown", ctrlKey: true, repeat: true });
    expect(s().activeId).toBe("a.txt");
  });

  it("Ctrl+W closes the active tab (asking about unsaved changes); Ctrl+Shift+W reopens it; the focus stays", async () => {
    const { s, open } = setup();
    act(() => s().openView(D.commitView("abcdef12")));
    await open("a.txt", "b.txt");
    tabOf("b.txt").focus();
    key(tabOf("b.txt"), { key: "w", ctrlKey: true });
    expect(titles()).toEqual(["abcdef12", "a.txt"]);
    // The next document's view takes the focus.
    await waitFor(() => expect(document.activeElement).toBe(editorOf("a.txt")));
    // A view without an editor: the closed tab took the focus with it, so the active tab gets it, not the page.
    key(editorOf("a.txt"), { key: "w", ctrlKey: true });
    expect(titles()).toEqual(["abcdef12"]);
    await waitFor(() => expect(document.activeElement).toBe(tabOf("abcdef12")));
    key(tabOf("abcdef12"), { key: "W", ctrlKey: true, shiftKey: true });
    key(tabOf("a.txt"), { key: "W", ctrlKey: true, shiftKey: true });
    expect(titles()).toEqual(["abcdef12", "a.txt", "b.txt"]);
    expect(s().activeId).toBe("b.txt");
    // Unsaved changes: the usual question.
    act(() => s().setMode("b.txt", "edit"));
    await waitFor(() => editorOf("b.txt"));
    act(() => typeText("b.txt", "beta!"));
    key(editorOf("b.txt"), { key: "w", ctrlKey: true });
    expect(await screen.findByText("Save the changes to b.txt?")).toBeInTheDocument();
    // A key while it is asked does not act behind it.
    key(screen.getByRole("button", { name: "Discard" }), { key: "PageDown", ctrlKey: true });
    expect(s().activeId).toBe("b.txt");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(titles()).toEqual(["abcdef12", "a.txt", "b.txt, unsaved changes"]);
  });

  it("Ctrl+Shift+E switches between Edit and the file's view; Ctrl+Shift+S saves every tab; Ctrl+S the active one", async () => {
    const { s, open, disk } = setup({ "n.md": "# N" });
    await open("a.txt", "n.md");
    tabOf("n.md").focus();
    key(tabOf("n.md"), { key: "E", ctrlKey: true, shiftKey: true });
    expect(s().docs.find((d) => d.id === "n.md")?.mode).toBe("edit");
    act(() => typeText("n.md", "# N!"));
    act(() => s().activate("a.txt"));
    act(() => s().setMode("a.txt", "edit"));
    act(() => typeText("a.txt", "alpha!"));
    key(editorOf("a.txt"), { key: "s", ctrlKey: true });
    await waitFor(() => expect(disk["a.txt"]).toBe("alpha!"));
    expect(disk["n.md"]).toBe("# N");
    act(() => typeText("a.txt", "alpha!!"));
    key(editorOf("a.txt"), { key: "S", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(disk["n.md"]).toBe("# N!"));
    expect(disk["a.txt"]).toBe("alpha!!");
    act(() => s().activate("n.md"));
    key(editorOf("n.md"), { key: "E", ctrlKey: true, shiftKey: true });
    expect(s().docs.find((d) => d.id === "n.md")?.mode).toBe("preview");
  });

  it('follow Settings › Keyboard: changed keys work, the old ones no longer do, "" turns one off', async () => {
    const { s, open } = setup();
    await open("a.txt", "b.txt");
    act(() => setShortcutOverrides({ closeDocument: "Ctrl+Alt+W", nextDocument: "" }));
    tabOf("b.txt").focus();
    key(tabOf("b.txt"), { key: "PageDown", ctrlKey: true });
    expect(s().activeId).toBe("b.txt");
    key(tabOf("b.txt"), { key: "w", ctrlKey: true });
    expect(titles()).toEqual(["a.txt", "b.txt"]);
    key(tabOf("b.txt"), { key: "w", ctrlKey: true, altKey: true });
    expect(titles()).toEqual(["a.txt"]);
  });
});

describe("same-named tabs (T-INV-64, DOC-10)", () => {
  it("show the folder that tells them apart, in the tab, its name, tooltip-free views and the close question", async () => {
    const { s, open } = setup({ "src/fs/mod.rs": "a", "src/search/mod.rs": "b", "lib.rs": "c" });
    await open("src/fs/mod.rs", "src/search/mod.rs", "lib.rs");
    expect(titles()).toEqual(["mod.rs — fs", "mod.rs — search", "lib.rs"]);
    expect([...document.querySelectorAll(".documents__hint")].map((e) => e.textContent)).toEqual([
      "fs",
      "search",
    ]);
    expect(row().getByRole("button", { name: "Close mod.rs — search" })).toBeInTheDocument();
    act(() => s().setMode("src/fs/mod.rs", "edit"));
    act(() => s().activate("src/fs/mod.rs"));
    act(() => typeText("mod.rs", "a!"));
    act(() => void s().requestClose(["src/fs/mod.rs"]));
    expect(await screen.findByText("Save the changes to mod.rs — fs?")).toBeInTheDocument();
  });
});

describe("reordering, reopening and the list of open tabs (T-INV-64, DOC-11)", () => {
  it("Ctrl+Shift+←/→ move the focused tab; it keeps the focus", async () => {
    const { s, open } = setup({ "c.txt": "gamma" });
    await open("a.txt", "b.txt", "c.txt");
    tabOf("a.txt").focus();
    key(tabOf("a.txt"), { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    expect(titles()).toEqual(["b.txt", "a.txt", "c.txt"]);
    await waitFor(() => expect(document.activeElement).toBe(tabOf("a.txt")));
    key(tabOf("a.txt"), { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    key(tabOf("a.txt"), { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    expect(titles()).toEqual(["b.txt", "c.txt", "a.txt"]);
    key(tabOf("a.txt"), { key: "ArrowLeft", ctrlKey: true, shiftKey: true });
    expect(titles()).toEqual(["b.txt", "a.txt", "c.txt"]);
    // Plain arrows still move between tabs.
    key(tabOf("a.txt"), { key: "ArrowRight" });
    expect(s().activeId).toBe("c.txt");
  });

  it("a dragged tab lands in the gap nearest the pointer", async () => {
    const { open } = setup({ "c.txt": "gamma" });
    await open("a.txt", "b.txt", "c.txt");
    // Each tab 100 px wide, side by side.
    row()
      .getAllByRole("tab")
      .forEach((t, i) => {
        t.parentElement!.getBoundingClientRect = () =>
          ({ left: i * 100, width: 100, right: i * 100 + 100 }) as DOMRect;
      });
    const a = tabOf("a.txt").parentElement!;
    fireEvent.pointerDown(a, { button: 0, pointerId: 1, clientX: 10 });
    fireEvent.pointerMove(a, { pointerId: 1, clientX: 12 }); // under 5 px: not a drag yet
    expect(document.querySelector(".documents__tab--dragging")).toBeNull();
    fireEvent.pointerMove(a, { pointerId: 1, clientX: 160 });
    expect(a).toHaveClass("documents__tab--dragging");
    expect(tabOf("c.txt").parentElement).toHaveClass("documents__tab--drop-before");
    fireEvent.pointerUp(a, { pointerId: 1, clientX: 160 });
    expect(titles()).toEqual(["b.txt", "a.txt", "c.txt"]);
    expect(document.querySelector(".documents__tab--dragging")).toBeNull();
    // To the end.
    const b = tabOf("b.txt").parentElement!;
    fireEvent.pointerDown(b, { button: 0, pointerId: 2, clientX: 10 });
    fireEvent.pointerMove(b, { pointerId: 2, clientX: 290 });
    fireEvent.pointerUp(b, { pointerId: 2, clientX: 290 });
    expect(titles()).toEqual(["a.txt", "c.txt", "b.txt"]);
  });

  it("▾ lists the open tabs and reopens the last closed one", async () => {
    const { s, open } = setup();
    await open("a.txt", "b.txt");
    fireEvent.click(screen.getByRole("button", { name: "List of open documents" }));
    const menu = screen.getByRole("menu", { name: "Open documents" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["a.txt", "b.txt (shown)", "Reopen the last closed tabCtrl+Shift+W"]);
    expect(within(menu).getByRole("menuitem", { name: /^Reopen/ })).toBeDisabled();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "a.txt" }));
    expect(s().activeId).toBe("a.txt");
    await waitFor(() => expect(document.activeElement).toBe(tabOf("a.txt")));
    await act(() => s().requestClose(["a.txt"]));
    fireEvent.click(screen.getByRole("button", { name: "List of open documents" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Reopen the last closed tab/ }));
    expect(titles()).toEqual(["b.txt", "a.txt"]);
  });
});

describe("menu and mode fixes (T-INV-64, DOC-13)", () => {
  it("Close others is off when the only other tab is Settings", async () => {
    const { s, open } = setup();
    await open("a.txt");
    act(() => s().openView("settings"));
    act(() => s().showDocuments("a.txt"));
    fireEvent.contextMenu(tabOf("a.txt"));
    expect(screen.getByRole("menuitem", { name: "Close others" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: /^Close$/ })).toHaveAttribute(
      "aria-keyshortcuts",
      "Control+W",
    );
  });

  it("an untitled document has no mode buttons (Edit is its only mode)", async () => {
    const { s } = setup();
    act(() => s().newUntitled());
    expect(await screen.findByRole("textbox", { name: "Contents of Untitled-1" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Mode" })).toBeNull();
    expect(screen.queryByRole("button", { name: "View" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Diff" })).toBeNull();
  });

  it("a JavaScript file's Formatted / As written sit in the document's bar with the modes", async () => {
    const { open } = setup(
      { "x.js": "let a;" },
      { formatJs: vi.fn(async (t: string) => ({ ok: true as const, text: t })) },
    );
    await open("x.js");
    const group = screen.getByRole("group", { name: "JavaScript view" });
    expect(group.closest(".documents__bar")).toBe(
      screen.getByRole("group", { name: "Mode" }).closest(".documents__bar"),
    );
  });
});
