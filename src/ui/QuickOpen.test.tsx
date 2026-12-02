// T-INV-70 (STAB-24) — the quick-open palette (REQ-NAV-01..04; AC-M3-40..42) against a fake file source: the
// keyboard, `name:line`, the notes (listing, nothing found, the 50 000 cap, an error) and the background refresh.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FileList } from "../ipc/types";
import { QuickOpen, type QuickOpenSource } from "./QuickOpen";
import { paletteCommands } from "./commands";
import { DEFAULT_SHORTCUTS } from "./shortcuts";

const FILES = ["README.md", "src/main.rs", "src/lib.rs", "docs/main/overview.md", "src/App.tsx"];

function setup(opts: {
  last?: FileList | null;
  refresh?: () => Promise<FileList>;
  recents?: string[];
}) {
  const source: QuickOpenSource = {
    last: vi.fn(() => (opts.last === undefined ? { files: FILES, limited: false } : opts.last)),
    refresh: vi.fn(opts.refresh ?? (() => new Promise<FileList>(() => {}))),
    recents: vi.fn(() => opts.recents ?? []),
  };
  const onChoose = vi.fn();
  const onClose = vi.fn();
  render(<QuickOpen projectId="p1" source={source} onChoose={onChoose} onClose={onClose} />);
  const input = screen.getByRole("combobox", { name: "Go to file" });
  const type = (text: string) => fireEvent.change(input, { target: { value: text } });
  const key = (k: string) => fireEvent.keyDown(input, { key: k });
  const options = () => screen.queryAllByRole("option").map((o) => o.textContent);
  const selected = () =>
    screen.getAllByRole("option").find((o) => o.getAttribute("aria-selected") === "true")
      ?.textContent;
  return { source, onChoose, onClose, input, type, key, options, selected };
}

describe("QuickOpen", () => {
  it("shows the last list at once with the focus in the field; recents first (AC-M3-42)", () => {
    const { input, options, source } = setup({ recents: ["src/lib.rs"] });
    expect(input).toHaveFocus();
    expect(source.last).toHaveBeenCalledWith("p1");
    expect(source.refresh).toHaveBeenCalledWith("p1");
    expect(options()[0]).toBe("lib.rssrcrecent");
    expect(options()).toHaveLength(FILES.length);
  });

  it("filters as you type, highlights the matched characters and ranks the file name first (AC-M3-41)", () => {
    const { type, options } = setup({});
    type("main");
    expect(options()).toEqual(["main.rssrc", "overview.mddocs/main"]);
    const marks = Array.from(
      screen.getAllByRole("option")[0]!.querySelectorAll("mark"),
      (m) => m.textContent,
    );
    expect(marks).toEqual(["main"]);
  });

  it("moves with the arrows and Page keys within the list; Enter chooses (REQ-NAV-02)", () => {
    const { key, selected, onChoose, input } = setup({});
    expect(selected()).toBe("README.md");
    key("ArrowDown");
    key("ArrowDown");
    expect(selected()).toBe("lib.rssrc");
    key("PageDown");
    expect(selected()).toBe("App.tsxsrc");
    key("ArrowDown");
    expect(selected()).toBe("App.tsxsrc");
    key("PageUp");
    key("ArrowUp");
    expect(selected()).toBe("README.md");
    expect(input).toHaveAttribute("aria-activedescendant", screen.getAllByRole("option")[0]!.id);
    key("Enter");
    expect(onChoose).toHaveBeenCalledWith("README.md", null);
  });

  it("`name:line` opens at that line; the selection starts again at the top when the query changes (AC-M3-42)", () => {
    const { type, key, onChoose, selected } = setup({});
    type("lib");
    key("ArrowDown");
    type("main.rs:42");
    expect(selected()).toBe("main.rssrc");
    key("Enter");
    expect(onChoose).toHaveBeenCalledWith("src/main.rs", 42);
  });

  it("a click chooses; Esc and a click outside close; Tab keeps the focus in the field", () => {
    const { onChoose, onClose, key, input } = setup({});
    fireEvent.click(screen.getAllByRole("option")[1]!);
    expect(onChoose).toHaveBeenCalledWith("src/main.rs", null);
    const tab = fireEvent.keyDown(input, { key: "Tab" });
    expect(tab).toBe(false); // default prevented
    key("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
    // A click inside the dialog does not close it.
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("Enter with nothing matched chooses nothing; the note says so", () => {
    const { type, key, onChoose } = setup({});
    type("zzz");
    expect(screen.getByRole("status")).toHaveTextContent("No matching files");
    key("Enter");
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("before the first list it says it is listing; the refreshed list replaces it", async () => {
    let resolve!: (f: FileList) => void;
    const { options } = setup({
      last: null,
      refresh: () => new Promise<FileList>((r) => (resolve = r)),
    });
    expect(screen.getByRole("status")).toHaveTextContent("Listing files…");
    expect(options()).toEqual([]);
    await act(async () => resolve({ files: ["new.ts"], limited: false }));
    expect(options()).toEqual(["new.ts"]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says when not every file is listed, also beside “No matching files” (F-T-M3-12-13)", async () => {
    const { type } = setup({
      last: null,
      refresh: async () => ({ files: ["a.ts"], limited: true }),
    });
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Not every file is listed (more than 50,000).",
      ),
    );
    type("zzz");
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual([
      "No matching files",
      "Not every file is listed (more than 50,000).",
    ]);
  });

  it("a refresh that fails is said, and the last list stays usable", async () => {
    const { options } = setup({ refresh: async () => Promise.reject(new Error("gone")) });
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Could not list the files:"),
    );
    expect(options()).toHaveLength(FILES.length);
  });
});

describe("the command palette (`>` in Ctrl+P; T-INV-56, UX-02)", () => {
  function setupCommands(bindings = DEFAULT_SHORTCUTS) {
    const source: QuickOpenSource = {
      last: () => ({ files: FILES, limited: false }),
      refresh: () => new Promise<FileList>(() => {}),
      recents: () => [],
    };
    const run = vi.fn();
    render(
      <QuickOpen
        projectId="p1"
        source={source}
        onChoose={vi.fn()}
        onClose={vi.fn()}
        commands={{ list: () => paletteCommands(bindings), run }}
      />,
    );
    const input = screen.getByRole("combobox", { name: "Go to file" });
    const type = (text: string) => fireEvent.change(input, { target: { value: text } });
    const names = () =>
      screen.queryAllByRole("option").map((o) => o.querySelector(".quick-open__name")!.textContent);
    const row = (name: string) =>
      screen.getAllByRole("option").find((o) => o.textContent?.startsWith(name))!;
    return { input, type, run, names, row };
  }

  it("lists every action with the keys in force, then the keys of the terminals, the editor and the Explorer", () => {
    const { type, names, input, row } = setupCommands({
      ...DEFAULT_SHORTCUTS,
      zoomTerminal: "Ctrl+Alt+Z",
      fontReset: "",
    });
    expect(input).toHaveAttribute("placeholder", expect.stringContaining("> lists the commands"));
    type(">");
    expect(screen.getByRole("listbox")).toHaveAccessibleName("Commands");
    expect(names()).toContain("Next panel");
    expect(names()).toContain("Focus the Explorer");
    expect(row("Zoom the focused terminal")).toHaveTextContent("Ctrl+Alt+Z");
    expect(row("Next panel")).toHaveTextContent("F6");
    // Off: still listed and runnable, without keys.
    expect(row("Terminal font reset").querySelector("kbd")).toBeNull();
    expect(row("Find in the scrollback")).toHaveTextContent("TerminalCtrl+Shift+F");
    expect(row("Find in the scrollback")).toHaveAttribute("aria-disabled", "true");
    expect(row("Next panel")).not.toHaveAttribute("aria-disabled");
  });

  it("filters by words in the name, keys or area; Enter runs an action, not a listed key", () => {
    const { type, names, run, input } = setupCommands();
    type("> panel next");
    expect(names()).toEqual(["Next panel"]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(run).toHaveBeenCalledWith("nextPanel");
    run.mockClear();
    type(">explorer rename");
    expect(names()).toEqual(["Rename"]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(run).not.toHaveBeenCalled();
    type(">ctrl+shift+f");
    expect(names()).toEqual(["Find in the scrollback"]);
    type(">nothing like this");
    expect(names()).toEqual([]);
    expect(screen.getByRole("status")).toHaveTextContent("No matching commands");
    // Back to the files without the `>`.
    type("main");
    expect(screen.getByRole("listbox")).toHaveAccessibleName("Files");
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("moves with the arrows over the commands; a click runs one", () => {
    const { type, run, input, names } = setupCommands();
    type(">focus terminal");
    expect(names()).toEqual([
      "Zoom the focused terminal",
      "Focus the Claude Code terminal",
      "Focus the Personal terminal",
    ]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const options = screen.getAllByRole("option");
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.click(options[2]!);
    expect(run).toHaveBeenCalledWith("focusPersonal");
  });

  it("without commands, `>` is a file query", () => {
    const { type, options } = setup({});
    type(">");
    expect(options()).toEqual([]);
    expect(screen.getByRole("status")).toHaveTextContent("No matching files");
  });
});
