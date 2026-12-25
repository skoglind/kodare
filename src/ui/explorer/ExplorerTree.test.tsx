import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IpcError, type DirListing } from "../../ipc/types";
import { entry, item, menu, names, row, setup, TREE } from "./explorer.testkit";

/** jsdom has no layout. */
const pointAt = (el: Element | null) => {
  document.elementFromPoint = vi.fn(() => el);
};
const dragTo = async (from: string, over: Element) => {
  pointAt(over);
  fireEvent.pointerDown(row(from), { button: 0, clientX: 5, clientY: 5 });
  fireEvent.pointerMove(window, { clientX: 30, clientY: 40, buttons: 1 });
  await act(async () => fireEvent.pointerUp(window, { clientX: 30, clientY: 40 }));
};

describe("ExplorerTree rename on blur", () => {
  it("saves a changed name when the field loses focus, cancels an unchanged one, never submits twice", async () => {
    const { tree, ipc } = setup();
    await waitFor(() => expect(names()).toContain("README.md"));
    fireEvent.click(row("README.md"));
    fireEvent.keyDown(tree, { key: "F2" });
    fireEvent.blur(screen.getByRole("textbox"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(ipc.fsRename).not.toHaveBeenCalled();

    fireEvent.keyDown(tree, { key: "F2" });
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "NOTES.md" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.blur(input);
    });
    expect(ipc.fsRename).toHaveBeenCalledTimes(1);
    expect(ipc.fsRename).toHaveBeenCalledWith("p1", "README.md", "NOTES.md");
  });
});

describe("ExplorerTree robustness", () => {
  it("shows control and direction characters in names visibly", async () => {
    setup({}, { "": [entry("x\u202Egnp.sh", "file")] });
    await waitFor(() => expect(names()).toHaveLength(1));
    expect(screen.getByRole("treeitem")).toHaveTextContent("x\ufffdgnp.sh");
  });
});

describe("ExplorerTree external drops", () => {
  it("an inactive project's tree does not take drops", async () => {
    const { listeners } = setup({}, TREE, false);
    await waitFor(() => expect(names()).toContain("src"));
    expect(listeners.size).toBe(0);
  });
});

describe("ExplorerTree folder changes", () => {
  it("lists a folder once at a time: a burst of changes meanwhile causes one more listing", async () => {
    const { ipc, changed } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    ipc.fsListDir.mockClear();
    const releases: ((l: DirListing) => void)[] = [];
    ipc.fsListDir.mockImplementation(() => new Promise<DirListing>((r) => releases.push(r)));
    for (let i = 0; i < 20; i++) await changed("src");
    expect(ipc.fsListDir).toHaveBeenCalledTimes(1);
    await act(async () => releases[0]!({ entries: [entry("src/a.md", "file")], limited: false }));
    expect(ipc.fsListDir).toHaveBeenCalledTimes(2);
    await act(async () => releases[1]!({ entries: [entry("src/b.md", "file")], limited: false }));
    expect(ipc.fsListDir).toHaveBeenCalledTimes(2);
    expect(names()).toContain("src/b.md");
  });
});

describe("ExplorerTree operations", () => {
  it("Move to trash asks first, with the focus on Cancel: Delete then Enter does not trash", async () => {
    const { ipc, tree } = setup();
    await waitFor(() => expect(names()).toContain("README.md"));
    fireEvent.click(row("README.md"));
    fireEvent.keyDown(tree, { key: "Delete" });
    const dialog = screen.getByRole("alertdialog", { name: "Move README.md to the trash?" });
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    fireEvent.click(cancel);
    expect(ipc.fsTrash).not.toHaveBeenCalled();
    // Not the page body.
    await waitFor(() => expect(tree).toHaveFocus());
    fireEvent.contextMenu(row("README.md"));
    fireEvent.click(item("Move to trash"));
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", { name: "Move to trash" }),
      ),
    );
    expect(ipc.fsTrash).toHaveBeenCalledWith("p1", "README.md");
    await waitFor(() => expect(names()).not.toContain("README.md"));
  });

  it("Cut then Paste moves (tabs follow); Copy then Paste into the same folder duplicates", async () => {
    const { ipc, services } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.contextMenu(row("README.md"));
    expect(item("Paste")).toBeDisabled(); // nothing cut or copied
    fireEvent.click(item("Cut"));
    expect(row("README.md")).toHaveClass("explorer__row--cut");
    expect(row("README.md")).toHaveAccessibleName("README.md, cut");
    fireEvent.contextMenu(row("src"));
    await act(async () => fireEvent.click(item("Paste")));
    expect(ipc.fsMove).toHaveBeenCalledWith("p1", "README.md", "src");
    expect(services.pathMoved).toHaveBeenCalledWith("p1", "README.md", "src/README.md");
    await waitFor(() => expect(names()).toContain("src/README.md"));
    fireEvent.contextMenu(row("src"));
    expect(item("Paste")).toBeDisabled(); // the cut is used up
    fireEvent.keyDown(menu(), { key: "Escape" });

    fireEvent.click(row("a.test.ts"));
    fireEvent.keyDown(screen.getByRole("tree"), { key: "c", ctrlKey: true });
    await act(async () => fireEvent.keyDown(screen.getByRole("tree"), { key: "v", ctrlKey: true }));
    expect(ipc.fsCopy).toHaveBeenCalledWith("p1", "a.test.ts", "");
    await waitFor(() => expect(names()).toContain("a.test.ts copy"));
  });
});

describe("ExplorerTree: the menu, lost drags and cuts", () => {
  it("a cut entry follows a rename of its folder; a refused move is reported", async () => {
    const { ipc, services, tree } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.click(row("src/main.rs"));
    fireEvent.keyDown(tree, { key: "x", ctrlKey: true });
    fireEvent.click(row("src"));
    fireEvent.keyDown(tree, { key: "F2" });
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "code" } });
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    await waitFor(() => expect(names()).toContain("code"));
    fireEvent.click(row("code")); // the click on src above collapsed it
    await waitFor(() => expect(names()).toContain("code/main.rs"));
    expect(row("code/main.rs")).toHaveClass("explorer__row--cut");
    ipc.fsMove.mockRejectedValueOnce(new IpcError("AlreadyExists", "main.rs already exists"));
    fireEvent.contextMenu(screen.getByRole("tree"));
    await act(async () => fireEvent.click(item("Paste")));
    expect(ipc.fsMove).toHaveBeenCalledWith("p1", "code/main.rs", "");
    expect(services.notify).toHaveBeenCalledWith(
      "Could not move code/main.rs: main.rs already exists",
    );
  });
});

describe("ExplorerTree multi-select and keys", () => {
  const chosen = () =>
    screen
      .getAllByRole("treeitem")
      .filter((r) => r.getAttribute("aria-selected") === "true")
      .map((r) => r.getAttribute("data-path"));
  const key = (k: string, init: KeyboardEventInit = {}) =>
    fireEvent.keyDown(screen.getByRole("tree"), { key: k, ...init });

  it("Ctrl+click toggles rows, Shift+click selects a range; neither opens; a plain click selects one", async () => {
    const { services, tree } = setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    expect(tree).toHaveAttribute("aria-multiselectable", "true");
    fireEvent.click(row("src"));
    fireEvent.click(row("a.test.ts"), { ctrlKey: true });
    expect(chosen()).toEqual(["src", "a.test.ts"]);
    expect(services.openFile).not.toHaveBeenCalled();
    // The row the keyboard is on is outlined; every selected row has the selection's look.
    expect(row("a.test.ts")).toHaveClass("explorer__row--focus", "explorer__row--selected");
    expect(row("src")).toHaveClass("explorer__row--selected");
    expect(row("src")).not.toHaveClass("explorer__row--focus");
    expect(tree).toHaveAttribute("aria-activedescendant", row("a.test.ts").id);
    fireEvent.click(row("src"), { ctrlKey: true });
    expect(chosen()).toEqual(["a.test.ts"]);
    // From the anchor (the last Ctrl+clicked row) to the clicked one.
    fireEvent.click(row("a.test.ts"));
    fireEvent.click(row("out"), { shiftKey: true });
    expect(chosen()).toEqual(["out", "link", "a.test.ts"]);
    fireEvent.click(row("README.md"), { shiftKey: true });
    expect(chosen()).toEqual(["a.test.ts", "README.md"]);
    expect(services.openFile).toHaveBeenCalledTimes(1); // only the plain click on a.test.ts
    fireEvent.click(row("README.md"));
    expect(chosen()).toEqual(["README.md"]);
  });

  it("Shift+arrows extend, Ctrl+A selects all, Escape goes back to one; Ctrl+arrows and Ctrl+Space pick rows apart", async () => {
    setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    key("ArrowDown");
    key("ArrowDown", { shiftKey: true });
    key("ArrowDown", { shiftKey: true });
    expect(chosen()).toEqual(["src", "out", "link"]);
    key("ArrowUp", { shiftKey: true });
    expect(chosen()).toEqual(["src", "out"]);
    key("End", { shiftKey: true });
    expect(chosen()).toEqual(["src", "out", "link", "a.test.ts", "README.md"]);
    key("Escape");
    expect(chosen()).toEqual(["README.md"]);
    key("a", { ctrlKey: true });
    expect(chosen()).toEqual(["src", "out", "link", "a.test.ts", "README.md"]);
    key("Home");
    expect(chosen()).toEqual(["src"]);
    key("ArrowDown", { ctrlKey: true });
    key("ArrowDown", { ctrlKey: true });
    expect(chosen()).toEqual(["src"]);
    expect(row("link")).toHaveClass("explorer__row--focus");
    key(" ", { ctrlKey: true });
    expect(chosen()).toEqual(["src", "link"]);
    key(" ", { ctrlKey: true });
    expect(chosen()).toEqual(["src"]);
  });

  it("Delete asks with the count and the names, then trashes every selected entry", async () => {
    const { ipc } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.click(row("a.test.ts"));
    // An entry inside a selected folder goes with the folder, not on its own.
    fireEvent.click(row("src/main.rs"), { ctrlKey: true });
    fireEvent.click(row("src"), { ctrlKey: true });
    fireEvent.click(row("README.md"), { ctrlKey: true });
    key("Delete");
    const dialog = screen.getByRole("alertdialog", { name: "Move 3 items to the trash?" });
    expect(dialog).toHaveTextContent("src, a.test.ts, README.md");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(ipc.fsTrash).not.toHaveBeenCalled();
    key("Delete");
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: "Move 3 items to trash",
        }),
      ),
    );
    expect(ipc.fsTrash.mock.calls.map((c) => c[1])).toEqual(["src", "a.test.ts", "README.md"]);
    await waitFor(() => expect(names()).toEqual(["out", "link"]));
  });

  it("dragging a selected row moves the whole selection; one refusal refuses all", async () => {
    const { ipc, services } = setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    fireEvent.click(row("src"));
    fireEvent.click(row("a.test.ts"), { ctrlKey: true });
    await dragTo("a.test.ts", row("src"));
    expect(ipc.fsMove).not.toHaveBeenCalled();
    expect(services.notify).toHaveBeenCalledWith("A folder cannot be moved into itself.");
    await act(() => new Promise((r) => setTimeout(r, 0))); // the click a drag ends with is over
    fireEvent.click(row("src"), { ctrlKey: true }); // out of the selection
    fireEvent.click(row("README.md"), { ctrlKey: true });
    await dragTo("README.md", row("src"));
    expect(ipc.fsMove.mock.calls.map((c) => c[1])).toEqual(["a.test.ts", "README.md"]);
    await waitFor(() => expect(names()).not.toContain("README.md"));
  });
});
