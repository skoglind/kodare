// Structured files as a tree (T-M4-11, AC-M4-17, -19): split from DocumentsPanel.test.tsx by view (T-INV-68,
// DOC-26). The parsers: tree/tree.test.ts.
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";
import { setup, editor, text } from "./documentsPanel.testkit";

describe("structured files as a tree (T-M4-11, AC-M4-17, -19)", () => {
  const json =
    '{\n  "name": "kodare",\n  "scripts": {\n    "test": "vitest run",\n    "lint": "oxlint"\n  },\n  "files": [1, 2, 3]\n}\n';
  const rows = () => screen.getAllByRole("treeitem").map((r) => r.getAttribute("data-node"));
  const row = (path: string) =>
    screen.getAllByRole("treeitem").find((r) => r.getAttribute("data-node") === path)!;

  it("opens JSON as a tree: typed values, sizes, expand and collapse (also all)", async () => {
    const { store } = setup({ "package.json": json });
    act(() => store.getState().open("package.json"));
    await waitFor(() =>
      expect(screen.getByRole("tree", { name: "Tree of package.json" })).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Tree" })).toHaveAttribute("aria-pressed", "true");
    // Tree / Edit only, no View (D-064); opened fully expanded.
    expect(screen.queryByRole("button", { name: "View" })).toBeNull();
    expect(rows()).toHaveLength(8);
    expect(row("name")).toHaveTextContent('name: "kodare"string');
    expect(row("scripts")).toHaveTextContent("scripts: {2}");
    expect(row("files")).toHaveTextContent("files: [3]");
    expect(row("scripts")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(rows()).toEqual(["name", "scripts", "files"]);
    fireEvent.click(row("scripts"));
    expect(rows()).toEqual(["name", "scripts", "scripts.test", "scripts.lint", "files"]);
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(rows()).toHaveLength(8);
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(rows()).toEqual(["name", "scripts", "files"]);
    // The keyboard: Right expands, Down moves, Left goes to the parent.
    const tree = screen.getByRole("tree");
    fireEvent.keyDown(tree, { key: "Home" });
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    expect(row("scripts")).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    expect(row("scripts.test")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tree, { key: "ArrowLeft" });
    expect(row("scripts")).toHaveAttribute("aria-selected", "true");
  });

  it("filters to matches and their parents; copies a value and a path", async () => {
    const { store, services } = setup({ "package.json": json });
    act(() => store.getState().open("package.json"));
    await waitFor(() => expect(screen.getByRole("tree")).toBeInTheDocument());
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter package.json" }), {
      target: { value: "oxlint" },
    });
    await waitFor(() => expect(rows()).toEqual(["scripts", "scripts.lint"]));
    expect(screen.getByRole("status")).toHaveTextContent("1 match");
    fireEvent.contextMenu(row("scripts.lint"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy path" }));
    expect(services.ipc.clipboardWrite).toHaveBeenLastCalledWith("clipboard", "scripts.lint");
    fireEvent.contextMenu(row("scripts"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Copy value/ }));
    expect(services.ipc.clipboardWrite).toHaveBeenLastCalledWith(
      "clipboard",
      '{\n  "test": "vitest run",\n  "lint": "oxlint"\n}',
    );
  });

  it("follows edits; an invalid file shows the text with a notice naming the line", async () => {
    const { store } = setup({ "a.json": '{"a": 1}' });
    act(() => store.getState().open("a.json"));
    await waitFor(() => expect(rows()).toEqual(["a"]));
    act(() => store.getState().edit("a.json", '{"a": 1, "b": 2}'));
    expect(rows()).toEqual(["a", "b"]);
    act(() => store.getState().edit("a.json", '{\n  "a": 1,\n  "b" 2\n}'));
    expect(screen.queryByRole("tree")).toBeNull();
    expect(screen.getByText(/Could not read a\.json as JSON \(line 3\)/)).toBeInTheDocument();
    expect(text()).toContain('"b" 2');
    fireEvent.click(screen.getByRole("button", { name: "Edit at line 3" }));
    expect(store.getState().docs[0]!.mode).toBe("edit");
  });

  it("keeps the expanded nodes across a tab switch and a remount", async () => {
    const { store, remount } = setup({ "package.json": json });
    act(() => store.getState().open("package.json"));
    await waitFor(() => expect(screen.getByRole("tree")).toBeInTheDocument());
    fireEvent.click(row("scripts"));
    expect(rows()).not.toContain("scripts.test");
    act(() => store.getState().open("a.txt"));
    act(() => store.getState().activate("package.json"));
    await waitFor(() => expect(rows()).toContain("files[0]"));
    expect(rows()).not.toContain("scripts.test");
    remount();
    await waitFor(() => expect(rows()).toContain("files[0]"));
    expect(rows()).not.toContain("scripts.test");
    expect(store.getState().docs[0]!.tree).toMatchObject({ all: true, flip: ["scripts"] });
  });

  it("YAML and TOML open as trees too", async () => {
    const { store } = setup({ "c.yaml": "a:\n  b: [1, 2]\n", "c.toml": "[t]\nk = true\n" });
    act(() => store.getState().open("c.yaml"));
    await waitFor(() => expect(rows()).toEqual(["a", "a.b", "a.b[0]", "a.b[1]"]));
    act(() => store.getState().open("c.toml"));
    await waitFor(() => expect(rows()).toEqual(["t", "t.k"]));
  });

  it("CSS: at-rules hold rules, colours get swatches, a click on a declaration opens Edit at its line", async () => {
    const css = "a { color: red !important; }\n@media print {\n  .x {\n    --gap: 4px;\n  }\n}\n";
    const { store } = setup({ "s.css": css });
    act(() => store.getState().open("s.css"));
    await waitFor(() => expect(screen.getByRole("tree")).toBeInTheDocument());
    expect(rows()).toEqual([
      "a",
      "a > color",
      "@media print",
      "@media print > .x",
      "@media print > .x > --gap",
    ]);
    expect(row("a > color").querySelector(".tree__swatch")).not.toBeNull();
    expect(row("a > color")).toHaveTextContent("!important");
    expect(row("@media print > .x > --gap")).toHaveClass("tree__row--custom");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "gap" } });
    await waitFor(() =>
      expect(rows()).toEqual(["@media print", "@media print > .x", "@media print > .x > --gap"]),
    );
    fireEvent.click(row("@media print > .x > --gap"));
    expect(store.getState().docs[0]!.mode).toBe("edit");
    const view = EditorView.findFromDOM(editor())!;
    await waitFor(() =>
      expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(4),
    );
  });
});

describe("tree review fixes (F-T-M4-11)", () => {
  const rows = () => screen.getAllByRole("treeitem");

  it("-01: a large array is not rendered whole before the view is measured", async () => {
    const big = JSON.stringify(Array.from({ length: 100_000 }, (_, i) => i));
    const { store } = setup({ "big.json": big });
    act(() => store.getState().open("big.json"));
    await waitFor(() => expect(screen.getByRole("tree")).toBeInTheDocument());
    expect(rows().length).toBeLessThanOrEqual(200);
    expect(rows()[0]).toHaveAttribute("aria-setsize", "100000");
  });

  it("-02: a click on a parent the filter holds open changes nothing", async () => {
    const { store } = setup({ "d.json": '{"deps": {"react": 1}, "x": 2}' });
    act(() => store.getState().open("d.json"));
    await waitFor(() => expect(screen.getByRole("tree")).toBeInTheDocument());
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "react" } });
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.click(rows()[0]!);
    expect(rows()).toHaveLength(2);
    expect(store.getState().docs[0]!.tree).toBeNull();
  });
});
