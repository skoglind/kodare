// The CSV table and the log View in the Documents panel (T-M3-10, T-INV-67): split from DocumentsPanel.test.tsx by
// view (T-INV-68, DOC-26). The table on its own: csv.test.ts.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";
import * as D from "../../state/documents";
import { isReadOnly } from "../../test/editor";
import { setup, editor, text, type } from "./documentsPanel.testkit";

describe("CSV and log views (T-M3-10)", () => {
  const gutters = () => document.querySelector(".cm-gutters");

  it("CSV opens as a table with a header, without line numbers; it offers Table / Edit only (AC-M3-24, -44, D-068)", async () => {
    const { store } = setup({
      "data.csv": 'name,note\r\nAda,"says ""hi"", twice"\r\nBo,"two\nlines"\r\n',
    });
    act(() => store.getState().open("data.csv"));
    const table = await screen.findByRole("region", { name: "Table of data.csv" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((c) => c.textContent),
    ).toEqual(["name", "note"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(
      rows.map((r) =>
        within(r)
          .getAllByRole("cell")
          .map((c) => c.textContent),
      ),
    ).toEqual([
      ["Ada", 'says "hi", twice'],
      ["Bo", "two ⏎ lines"], // one line per cell; the full value is the tooltip
    ]);
    expect(screen.getByRole("button", { name: "Table" })).toHaveAttribute("aria-pressed", "true");
    expect(gutters()).toBeNull();
    expect(screen.queryByRole("status")).toBeNull(); // no cap notice
    expect(screen.queryByRole("button", { name: "View" })).toBeNull(); // the table is its view (D-068)
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(text()).toContain("Ada"));
  });

  it("a CSV over 5 000 rows shows the first 5 000 and a notice (AC-M3-24)", async () => {
    const csv = "n\n" + Array.from({ length: 6000 }, (_, i) => `${i}`).join("\n");
    const { store } = setup({ "big.csv": csv });
    act(() => store.getState().open("big.csv"));
    const table = await screen.findByRole("region", { name: "Table of big.csv" });
    expect(table.querySelectorAll("tbody tr")).toHaveLength(5000); // below the header (F-T-M3-10-07)
    expect(screen.getByRole("status")).toHaveTextContent("Showing the first 5,000 rows");
  });

  it("a very wide CSV shows the first 200 columns and says so (F-T-M3-10-03)", async () => {
    const wide = Array.from({ length: 5000 }, (_, i) => `c${i}`).join(",");
    const { store } = setup({ "wide.csv": `${wide}\n1,2\n` });
    act(() => store.getState().open("wide.csv"));
    const table = await screen.findByRole("region", { name: "Table of wide.csv" });
    expect(table.querySelectorAll("th")).toHaveLength(200);
    expect(table.querySelectorAll("tbody tr td")).toHaveLength(200);
    expect(screen.getByRole("status")).toHaveTextContent("Showing the first 200 columns.");
  });

  it("a line opened in a CSV shows it in Edit, not the table (F-T-M3-10-05, D-031, D-068)", async () => {
    const { store } = setup({ "data.csv": "a,b\n1,2\n3,4\n" });
    act(() => store.getState().open("data.csv", { goto: { line: 3, range: [0, 1] } }));
    await waitFor(() => expect(text()).toBe("a,b\n1,2\n3,4\n"));
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "true");
    const view = EditorView.findFromDOM(editor())!;
    await waitFor(() => expect(view.state.selection.main.from).toBe(8));
  });

  it("the table restores and reports its scroll position as the first visible line (F-T-M3-13-02, F-M3-Q-01)", async () => {
    // CRLF: the line numbers are the same as in the text views.
    const csv = "n\r\n" + Array.from({ length: 300 }, (_, i) => `row${i}`).join("\r\n");
    const { store } = setup({ "big.csv": csv });
    act(() => store.getState().open("big.csv"));
    act(() => store.getState().setScroll("big.csv", 101)); // the line of row100 (line 0 is the header)
    // Shown again (as after a restart): the row of that line is at the top.
    act(() => store.getState().setMode("big.csv", "edit"));
    act(() => store.getState().setMode("big.csv", "table"));
    const table = await screen.findByRole("region", { name: "Table of big.csv" });
    expect(table.scrollTop).toBe(100 * 22);
    table.scrollTop = 50 * 22;
    fireEvent.scroll(table);
    await waitFor(() => expect(store.getState().docs[0]!.scrollTop).toBe(51), { timeout: 1000 });
  });

  it("an empty CSV says so", async () => {
    const { store } = setup({ "empty.csv": "" });
    act(() => store.getState().open("empty.csv"));
    expect(await screen.findByText("empty.csv is empty.")).toBeInTheDocument();
  });

  it("a ;-separated CSV is split by ;, named in the bar; another separator can be chosen for the tab (T-INV-67, DOC-22)", async () => {
    const { store } = setup({ "excel.csv": "namn;pris\r\nÄpple;12,50\r\nPäron;9\r\n" });
    act(() => store.getState().open("excel.csv"));
    const table = await screen.findByRole("region", { name: "Table of excel.csv" });
    const headers = () =>
      within(table)
        .getAllByRole("columnheader")
        .map((c) => c.textContent);
    expect(headers()).toEqual(["namn", "pris"]);
    expect(within(table).getAllByRole("row")[1]).toHaveTextContent("Äpple12,50");
    const separator = screen.getByRole("combobox", { name: "Separator" });
    expect(separator).toHaveValue(";");
    expect(within(separator).getByRole("option", { selected: true })).toHaveTextContent(
      "Semicolon (found in the file)",
    );
    fireEvent.change(separator, { target: { value: "," } });
    expect(headers()).toEqual(["namn;pris", ""]);
    // Kept for the tab: shown again, it is still split by commas.
    act(() => store.getState().setMode("excel.csv", "edit"));
    expect(screen.queryByRole("combobox", { name: "Separator" })).toBeNull();
    act(() => store.getState().setMode("excel.csv", "table"));
    expect(await screen.findByRole("combobox", { name: "Separator" })).toHaveValue(",");
  });

  it("a log shows no ANSI sequences in View; Edit edits and saves the file as it is (AC-M3-25)", async () => {
    const raw = "\x1b[32mok\x1b[0m start\n\x1b[31merror\x1b[0m stop\n";
    const { store, disk } = setup({ "app.log": raw });
    act(() => store.getState().open("app.log"));
    await waitFor(() => expect(text()).toBe("ok start\nerror stop\n"));
    expect(isReadOnly("app.log")).toBe(true);
    expect(document.querySelector(".cm-lineNumbers")).not.toBeNull(); // the file's lines (TASK-000101)
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(text()).toBe(raw));
    type(raw + "more\n");
    await act(() => store.getState().save(store.getState().activeId!));
    expect(disk["app.log"]).toBe(raw + "more\n");
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    await waitFor(() => expect(text()).toBe("ok start\nerror stop\nmore\n"));
  });

  it("the log View never writes its text back: Ctrl+S, a reload (F-T-M3-10-01, -02)", async () => {
    const raw = "\x1b[31mone\x1b[0m\n";
    const { store, ipc, disk } = setup({ "app.log": raw });
    act(() => store.getState().open("app.log"));
    await waitFor(() => expect(text()).toBe("one\n"));
    fireEvent.keyDown(editor(), { key: "s", code: "KeyS", ctrlKey: true });
    await act(async () => {});
    expect(ipc.fsWriteFile).not.toHaveBeenCalled();
    expect(disk["app.log"]).toBe(raw);
    const id = store.getState().activeId!;
    expect(D.isDirty(store.getState().docs.find((d) => d.id === id)!)).toBe(false);
    // The text replaced from outside (a reload): the View follows and the document stays clean.
    const next = raw + "\x1b[32mtwo\x1b[0m\n";
    act(() =>
      store.setState((st) => ({
        docs: st.docs.map((d) =>
          d.id === id && d.load.status === "loaded" && d.load.content.kind === "text"
            ? { ...d, load: { ...d.load, content: { ...d.load.content, text: next } } }
            : d,
        ),
      })),
    );
    await waitFor(() => expect(text()).toBe("one\ntwo\n"));
    expect(D.isDirty(store.getState().docs.find((d) => d.id === id)!)).toBe(false);
  });

  it("a hit's columns land on the same text in a log's View; progress lines stay lines (F-T-M3-10-05, F-M3-Q-01)", async () => {
    const { store } = setup({ "run.log": "10%\r100%\n\x1b[31merror\x1b[0m: disk full\n" });
    // Line 3: the lone CR is a line break, as in CodeMirror and the search.
    act(() =>
      store.getState().open("run.log", { goto: { line: 3, range: [16, 20] }, mode: "view" }),
    );
    await waitFor(() => expect(text()).toContain("error: disk full"));
    const view = EditorView.findFromDOM(editor())!;
    expect(view.state.doc.lines).toBe(4);
    await waitFor(() => {
      const sel = view.state.selection.main;
      expect(view.state.sliceDoc(sel.from, sel.to)).toBe("disk");
    });
  });
});
