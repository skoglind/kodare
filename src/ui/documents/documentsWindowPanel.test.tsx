// TASK-000090 — the Documents panel's side of the Documents window: the button beside New file, "Move to window" /
// "Move to panel" in a tab's menu (files, untitled documents and Git views only), and the window's variant without
// the panel's "Documents | Settings" header.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as D from "../../state/documents";
import { createDocumentsStore } from "../../state/documentsStore";
import { DocumentsPanel } from "./DocumentsPanel";
import { setup, tab } from "./documentsPanel.testkit";

describe("the Documents panel and the Documents window (TASK-000090)", () => {
  it("has a button that opens the window, beside New file", () => {
    const openWindow = vi.fn();
    setup({}, "", { openWindow });
    fireEvent.click(screen.getByRole("button", { name: "Open the Documents window" }));
    expect(openWindow).toHaveBeenCalledTimes(1);
  });

  it("offers the other place in a file's menu, not in Settings', a decision's or a task's", async () => {
    const move = vi.fn();
    const { store } = setup({}, "", { otherPlace: { label: "Move to window", move } });
    act(() => {
      store.getState().open("a.txt");
      store.getState().openView(D.taskViewOf("TASK-000001"));
    });
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to window" }));
    expect(move).toHaveBeenCalledWith("p1", "a.txt");
    fireEvent.contextMenu(tab("TASK-000001"));
    expect(screen.queryByRole("menuitem", { name: "Move to window" })).toBeNull();
  });

  it("without the window's services there is neither the button nor the menu item", () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    expect(screen.queryByRole("button", { name: "Open the Documents window" })).toBeNull();
    fireEvent.contextMenu(tab("a.txt"));
    expect(screen.queryByRole("menuitem", { name: /^Move to/ })).toBeNull();
  });

  it("in the window: the tab row without the panel's Documents | Settings header", () => {
    const store = createDocumentsStore(
      "p1",
      { fsReadFile: vi.fn(() => new Promise(() => {})), fsWriteFile: vi.fn() } as never,
      vi.fn(),
    );
    render(
      <DocumentsPanel
        projectId="p1"
        store={store}
        services={{ ipc: {} as never, notify: vi.fn(), explorerFolder: () => "" }}
        place="window"
      />,
    );
    expect(screen.queryByRole("tablist", { name: "Right panel" })).toBeNull();
    expect(screen.getByRole("tablist", { name: "Open documents" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New file" })).toBeInTheDocument();
  });
});
