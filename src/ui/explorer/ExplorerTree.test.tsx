// T-M3-05 — Explorer tree component (AC-M3-10..14, -34) against a fake backend.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetSearchScopes, searchScope, setSearchScope } from "../../state/searchScope";
import {
  IpcError,
  type DirEntry,
  type DirListing,
  type DropMessage,
  type ImportResult,
} from "../../ipc/types";
import type { ExplorerState } from "../../state/projects";
import type { ExplorerServices } from "./ExplorerHost";
import type { SearchHandlers } from "../../ipc/commands";
import type { SearchHit } from "../../ipc/types";
import { ExplorerPanel } from "./ExplorerPanel";
import { ExplorerTree } from "./ExplorerTree";
import { ICONS, iconFor } from "./icons";
import { applyTheme, themeStore } from "../appearance";

const entry = (path: string, kind: DirEntry["kind"], patch: Partial<DirEntry> = {}): DirEntry => ({
  name: path.split("/").pop()!,
  path,
  kind,
  symlink: false,
  outsideRoot: false,
  broken: false,
  excluded: false,
  ...patch,
});

/** A fake project: directory listings by path; excluded entries only with showExcluded. */
function backend(dirs: Record<string, DirEntry[]>) {
  const fsListDir = vi.fn(
    async (_id: string, path: string, showExcluded: boolean): Promise<DirListing> => {
      const entries = dirs[path];
      if (!entries) throw new IpcError("NotFound", `${path} does not exist`);
      return { entries: entries.filter((e) => showExcluded || !e.excluded), limited: false };
    },
  );
  // Renames like the backend: the entry and everything below it move; listings follow.
  const fsRename = vi.fn(async (_id: string, path: string, name: string): Promise<string> => {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const to = parent === "" ? name : `${parent}/${name}`;
    if ((dirs[parent] ?? []).some((e) => e.path === to)) {
      throw new IpcError("AlreadyExists", `${to} already exists`);
    }
    const moved = (p: string) =>
      p === path || p.startsWith(`${path}/`) ? to + p.slice(path.length) : p;
    for (const key of Object.keys(dirs)) {
      const list = dirs[key]!.map((e) => ({
        ...e,
        path: moved(e.path),
        name: e.path === path ? name : e.name,
      }));
      delete dirs[key];
      dirs[moved(key)] = list;
    }
    return to;
  });
  const fsImportDrop = vi.fn(
    async (_id: string, _token: string, toDir: string): Promise<ImportResult> => ({
      copied: [toDir === "" ? "dropped.txt" : `${toDir}/dropped.txt`],
      failed: [],
    }),
  );
  const dropDiscard = vi.fn(async () => undefined);
  const parent = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  const join = (dir: string, name: string) => (dir === "" ? name : `${dir}/${name}`);
  const add = (dir: string, e: DirEntry) => {
    if ((dirs[dir] ?? []).some((x) => x.name === e.name))
      throw new IpcError("AlreadyExists", `${e.path} already exists`);
    dirs[dir] = [...(dirs[dir] ?? []), e];
  };
  const fsCreateFile = vi.fn(async (_id: string, dir: string, name: string) => {
    add(dir, entry(join(dir, name), "file"));
    return join(dir, name);
  });
  const fsCreateDir = vi.fn(async (_id: string, dir: string, name: string) => {
    add(dir, entry(join(dir, name), "dir"));
    dirs[join(dir, name)] = [];
    return join(dir, name);
  });
  const fsTrash = vi.fn(async (_id: string, path: string) => {
    dirs[parent(path)] = (dirs[parent(path)] ?? []).filter((e) => e.path !== path);
  });
  const fsMove = vi.fn(async (_id: string, path: string, toDir: string) => {
    const e = (dirs[parent(path)] ?? []).find((x) => x.path === path)!;
    const to = join(toDir, e.name);
    add(toDir, { ...e, path: to });
    dirs[parent(path)] = dirs[parent(path)]!.filter((x) => x.path !== path);
    return to;
  });
  const fsCopy = vi.fn(async (_id: string, path: string, toDir: string) => {
    const e = (dirs[parent(path)] ?? []).find((x) => x.path === path)!;
    const name = toDir === parent(path) ? `${e.name} copy` : e.name;
    add(toDir, { ...e, name, path: join(toDir, name) });
    return join(toDir, name);
  });
  const fsDuplicate = vi.fn(async (_id: string, path: string) => fsCopy(_id, path, parent(path)));
  const revealInFileManager = vi.fn(async () => undefined);
  const terminalCd = vi.fn(async () => undefined);
  const clipboardWrite = vi.fn(async () => undefined);
  // Content search: each started search keeps its handlers so a test can stream hits and end it.
  const searches: {
    query: string;
    showExcluded: boolean;
    handlers: SearchHandlers;
    scope: string;
  }[] = [];
  const searchStart = vi.fn(
    async (
      _id: string,
      query: string,
      showExcluded: boolean,
      handlers: SearchHandlers,
      scope = "",
    ) => {
      searches.push({ query, showExcluded, handlers, scope });
      return `s${searches.length}`;
    },
  );
  const searchCancel = vi.fn(async () => undefined);
  // Every file under the listed folders (Ctrl+P's list; the search scope picker's folders, TASK-000102).
  const fsListFiles = vi.fn(async () => ({
    files: Object.values(dirs)
      .flat()
      .filter((e) => e.kind === "file")
      .map((e) => e.path),
    limited: false,
  }));
  return {
    dirs,
    searches,
    searchStart,
    searchCancel,
    fsListFiles,
    fsListDir,
    fsRename,
    fsImportDrop,
    dropDiscard,
    fsCreateFile,
    fsCreateDir,
    fsTrash,
    fsMove,
    fsCopy,
    fsDuplicate,
    revealInFileManager,
    terminalCd,
    clipboardWrite,
  };
}

const TREE: Record<string, DirEntry[]> = {
  "": [
    entry("node_modules", "dir", { excluded: true }),
    entry("src", "dir"),
    entry("out", "other", { symlink: true, outsideRoot: true }),
    entry("link", "dir", { symlink: true }),
    entry("a.test.ts", "file"),
    entry("README.md", "file"),
  ],
  src: [entry("src/lib", "dir"), entry("src/main.rs", "file")],
  "src/lib": [entry("src/lib/x.rs", "file")],
  link: [entry("link/y.md", "file")],
  node_modules: [entry("node_modules/pkg", "dir", { excluded: true })],
};

function setup(initial: Partial<ExplorerState> = {}, dirs = TREE, active = true, panel = false) {
  const ipc = backend(structuredClone(dirs));
  const listeners = new Set<(m: DropMessage) => void>();
  const activeListeners = new Set<(path: string | null) => void>();
  const changeListeners = new Set<(dir: string) => void>();
  const services: ExplorerServices = {
    ipc,
    changes: {
      subscribe: (_projectId, l) => {
        changeListeners.add(l);
        return () => void changeListeners.delete(l);
      },
    },
    drops: {
      subscribe: (l) => {
        listeners.add(l);
        return () => void listeners.delete(l);
      },
    },
    notify: vi.fn(),
    selected: vi.fn(),
    openFile: vi.fn(),
    openHit: vi.fn(async () => true),
    pathMoved: vi.fn(),
    activeFiles: {
      subscribe: (_projectId, l) => {
        activeListeners.add(l);
        return () => void activeListeners.delete(l);
      },
    },
  };
  let current: ExplorerState = { expanded: [], showExcluded: false, ...initial };
  let setOuter: (fn: (s: ExplorerState) => ExplorerState) => void = () => {};
  function Harness() {
    const [state, setState] = useState<ExplorerState>(current);
    setOuter = (fn) =>
      setState((s) => {
        current = fn(s);
        return current;
      });
    const View = panel ? ExplorerPanel : ExplorerTree;
    return (
      <View
        projectId="p1"
        root="/home/u/proj"
        active={active}
        explorer={state}
        services={services}
        updateExplorer={(_id, fn) =>
          setState((s) => {
            current = fn(s);
            return current;
          })
        }
      />
    );
  }
  render(<Harness />);
  const drop = (m: DropMessage) => act(() => listeners.forEach((l) => l(m)));
  const activateFile = (path: string | null) => act(() => activeListeners.forEach((l) => l(path)));
  const changed = (dir: string) => act(() => changeListeners.forEach((l) => l(dir)));
  return {
    ipc,
    services,
    drop,
    activateFile,
    changed,
    listeners,
    state: () => current,
    tree: screen.getByRole("tree"),
    /** The `explorer.showExcluded` setting changed (F14-10: no toolbar button). */
    setShowExcluded: (v: boolean) => act(() => setOuter((s) => ({ ...s, showExcluded: v }))),
    refresh: () => fireEvent.keyDown(screen.getByRole("tree"), { key: "F5" }),
  };
}

/** The tree row for a path (its role is checked too). */
const row = (path: string) => {
  const el = document.querySelector<HTMLElement>(`[data-path="${path}"]`);
  if (!el) throw new Error(`no row for ${path}; rows: ${JSON.stringify(names())}`);
  expect(el).toHaveAttribute("role", "treeitem");
  return el;
};
const names = () => screen.queryAllByRole("treeitem").map((r) => r.getAttribute("data-path"));

describe("ExplorerTree", () => {
  it("shows the root's children and expands directories lazily on click (AC-M3-10)", async () => {
    const { ipc, state } = setup();
    await waitFor(() => expect(names()).toEqual(["src", "out", "link", "a.test.ts", "README.md"]));
    expect(ipc.fsListDir).toHaveBeenCalledTimes(1);
    fireEvent.click(row("src"));
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    expect(ipc.fsListDir).toHaveBeenLastCalledWith("p1", "src", false);
    expect(state().expanded).toEqual(["src"]);
    expect(row("src")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(row("src"));
    expect(names()).not.toContain("src/main.rs");
    expect(state().expanded).toEqual([]);
  });

  it("restores expanded directories, also nested ones, and forgets vanished ones (F-T-M3-05-08)", async () => {
    const { state } = setup({ expanded: ["src", "src/lib", "gone", "gone/deeper"] });
    await waitFor(() => expect(names()).toContain("src/lib/x.rs"));
    expect(row("src/lib/x.rs")).toHaveAttribute("aria-level", "3");
    // "gone" is not in the root listing: it and everything below it are forgotten.
    await waitFor(() => expect(state().expanded).toEqual(["src", "src/lib"]));
  });

  it("forgets an expanded directory whose listing says it no longer exists", async () => {
    const dirs = { ...TREE, src: undefined } as unknown as Record<string, DirEntry[]>;
    const { state } = setup({ expanded: ["src", "src/lib"] }, dirs);
    await waitFor(() => expect(state().expanded).toEqual([]));
  });

  it("navigates with the keyboard and opens files with Enter (AC-M3-10, AC-M3-11)", async () => {
    const { tree, services } = setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(row("src")).toHaveAttribute("aria-selected", "true");
    expect(tree).toHaveAttribute("aria-activedescendant", row("src").id);
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    await waitFor(() => expect(names()).toContain("src/lib"));
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    expect(row("src/lib")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    fireEvent.keyDown(tree, { key: "Enter" });
    // Enter keeps the tab (REQ-DOC-18).
    expect(services.openFile).toHaveBeenCalledWith("p1", "src/main.rs", { preview: false });
    fireEvent.keyDown(tree, { key: "ArrowLeft" });
    expect(row("src")).toHaveAttribute("aria-selected", "true");
  });

  it("opens a file with a single click as a preview, a double click keeps it (AC-M3-11, AC-M4-16)", async () => {
    const { services } = setup();
    await waitFor(() => expect(names()).toContain("README.md"));
    fireEvent.click(row("README.md"));
    expect(services.openFile).toHaveBeenLastCalledWith("p1", "README.md", { preview: true });
    fireEvent.doubleClick(row("README.md"));
    expect(services.openFile).toHaveBeenLastCalledWith("p1", "README.md", { preview: false });
    // A folder's double click opens nothing.
    const calls = vi.mocked(services.openFile).mock.calls.length;
    fireEvent.doubleClick(row("src"));
    expect(services.openFile).toHaveBeenCalledTimes(calls);
  });

  it("refresh reloads the loaded directories (AC-M3-12)", async () => {
    const { ipc, refresh } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    ipc.fsListDir.mockClear();
    refresh();
    await waitFor(() => expect(ipc.fsListDir).toHaveBeenCalledTimes(2));
    expect(ipc.fsListDir.mock.calls.map((c) => c[1]).sort()).toEqual(["", "src"]);
  });

  it("hides excluded entries until the setting shows them, dimmed (AC-M3-13, F14-10)", async () => {
    const { setShowExcluded } = setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    expect(names()).not.toContain("node_modules");
    expect(screen.queryByRole("button", { name: "Show excluded" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    setShowExcluded(true);
    await waitFor(() => expect(names()).toContain("node_modules"));
    expect(row("node_modules")).toHaveClass("explorer__row--excluded");
    expect(row("src")).not.toHaveClass("explorer__row--excluded");
  });

  it("marks links; one pointing outside is dimmed and cannot be opened (AC-M3-14)", async () => {
    const { services, state } = setup();
    await waitFor(() => expect(names()).toContain("out"));
    const out = row("out");
    expect(out).toHaveAttribute("aria-disabled", "true");
    expect(out).toHaveAttribute("title", expect.stringMatching(/outside the project/));
    fireEvent.click(out);
    fireEvent.keyDown(screen.getByRole("tree"), { key: "Enter" });
    expect(services.openFile).not.toHaveBeenCalled();
    expect(state().expanded).toEqual([]);
    // A link inside the root is marked but works.
    expect(row("link")).toHaveAttribute("aria-label", "link, symbolic link");
    expect(out).toHaveAttribute("aria-label", "out, link outside the project, cannot be opened");
    fireEvent.click(row("link"));
    await waitFor(() => expect(names()).toContain("link/y.md"));
  });

  it("shows file-type icons from the bundled set (AC-M3-33)", async () => {
    setup();
    await waitFor(() => expect(names()).toContain("a.test.ts"));
    expect(row("a.test.ts").querySelector("img")!.getAttribute("src")).toBe(
      iconFor("a.test.ts", "file"),
    );
    expect(iconFor("a.test.ts", "file")).not.toBe(iconFor("a.ts", "file"));
    expect(row("src").querySelector("img")!.getAttribute("src")).toBe(iconFor("src", "dir"));
  });

  it("a theme switch shows the light variant of a near-white icon, live (T-THEME-e, TH-04)", async () => {
    setup({}, { "": [entry("deno.json", "file"), entry("a.ts", "file")] });
    await waitFor(() => expect(names()).toContain("deno.json"));
    const src = (path: string) => row(path).querySelector("img")!.getAttribute("src");
    const dark = src("deno.json");
    try {
      act(() => applyTheme("light", document.documentElement, themeStore));
      expect(src("deno.json")).toBe(ICONS.get("deno_light"));
      expect(src("deno.json")).not.toBe(dark);
      expect(src("a.ts")).toBe(ICONS.get("typescript"));
      act(() => applyTheme("dark", document.documentElement, themeStore));
      expect(src("deno.json")).toBe(dark);
    } finally {
      delete document.documentElement.dataset.theme;
      themeStore.setState({ theme: "dark" });
    }
  });

  it("renames inline with F2: stem selected, Enter renames, the tree and documents follow (AC-M3-34)", async () => {
    const { tree, ipc, services, state } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.click(row("a.test.ts"));
    fireEvent.keyDown(tree, { key: "F2" });
    const input = screen.getByRole("textbox", {
      name: "New name for a.test.ts",
    }) as HTMLInputElement;
    expect(input.value).toBe("a.test.ts");
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 6]);
    fireEvent.change(input, { target: { value: "a.test.tsx" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(ipc.fsRename).toHaveBeenCalledWith("p1", "a.test.ts", "a.test.tsx");
    expect(services.pathMoved).toHaveBeenCalledWith("p1", "a.test.ts", "a.test.tsx");
    expect(screen.queryByRole("textbox")).toBeNull();

    // Renaming an expanded directory keeps it expanded under its new name.
    fireEvent.click(row("src"));
    fireEvent.click(row("src")); // collapse + expand: selected and expanded
    fireEvent.keyDown(tree, { key: "F2" });
    const dirInput = screen.getByRole("textbox") as HTMLInputElement;
    expect([dirInput.selectionStart, dirInput.selectionEnd]).toEqual([0, 3]);
    fireEvent.change(dirInput, { target: { value: "code" } });
    await act(async () => {
      fireEvent.keyDown(dirInput, { key: "Enter" });
    });
    expect(state().expanded).toEqual(["code"]);
  });

  it("keeps the input open with the error for an invalid or refused name; Esc cancels (AC-M3-34)", async () => {
    const { tree, ipc } = setup();
    await waitFor(() => expect(names()).toContain("README.md"));
    fireEvent.click(row("README.md"));
    fireEvent.keyDown(tree, { key: "F2" });
    let input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "a/b" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("alert")).toHaveTextContent("A name cannot contain /");
    expect(ipc.fsRename).not.toHaveBeenCalled();

    ipc.fsRename.mockRejectedValueOnce(new IpcError("AlreadyExists", "taken already exists"));
    input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "taken" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(screen.getByRole("alert")).toHaveTextContent("taken already exists");
    expect(screen.getByRole("textbox")).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(row("README.md")).toBeInTheDocument();
  });
});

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

describe("ExplorerTree robustness (T-M3-05 review)", () => {
  it("drops a response that arrives after 'Show excluded' changed (F-T-M3-05-05)", async () => {
    const { ipc, refresh, setShowExcluded } = setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    let release!: (l: DirListing) => void;
    ipc.fsListDir.mockImplementationOnce(() => new Promise<DirListing>((r) => (release = r)));
    refresh();
    setShowExcluded(true);
    await waitFor(() => expect(names()).toContain("node_modules"));
    await act(async () => release({ entries: [entry("stale.md", "file")], limited: false }));
    expect(names()).not.toContain("stale.md");
    expect(names()).toContain("node_modules");
  });

  it("keeps only the newest listing of a directory when requests overlap (F-T-M3-05-05)", async () => {
    const { ipc, refresh } = setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    const releases: ((l: DirListing) => void)[] = [];
    ipc.fsListDir.mockImplementation(() => new Promise<DirListing>((r) => releases.push(r)));
    refresh();
    refresh();
    await act(async () => releases[1]!({ entries: [entry("new.md", "file")], limited: false }));
    await act(async () => releases[0]!({ entries: [entry("old.md", "file")], limited: false }));
    expect(names()).toEqual(["new.md"]);
  });

  it("re-lists a directory when it is expanded again (F-T-M3-05-04)", async () => {
    const dirs = structuredClone(TREE);
    const { ipc } = setup({}, dirs);
    await waitFor(() => expect(names()).toHaveLength(5));
    fireEvent.click(row("src"));
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.click(row("src"));
    ipc.fsListDir.mockClear();
    fireEvent.click(row("src"));
    await waitFor(() => expect(ipc.fsListDir).toHaveBeenCalledWith("p1", "src", false));
    expect(names()).toContain("src/main.rs"); // the old listing stays visible meanwhile
  });

  it("F2 does nothing when the selection is no longer shown; the keyboard keeps working (F-T-M3-05-01)", async () => {
    const { tree, setShowExcluded } = setup({ showExcluded: true });
    await waitFor(() => expect(names()).toContain("node_modules"));
    fireEvent.click(row("node_modules"));
    fireEvent.click(row("node_modules")); // expanded and collapsed again: still selected
    setShowExcluded(false);
    await waitFor(() => expect(names()).toEqual(["src", "out", "link", "a.test.ts", "README.md"]));
    fireEvent.keyDown(tree, { key: "F2" });
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(row("src")).toHaveAttribute("aria-selected", "true");
  });

  it("ignores keys with modifiers and selects the first row when the tree is focused (F-T-M3-05-07/-12)", async () => {
    const { tree } = setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    fireEvent.focus(tree);
    expect(row("src")).toHaveAttribute("aria-selected", "true");
    expect(tree).toHaveAttribute("aria-activedescendant", row("src").id);
    fireEvent.keyDown(tree, { key: "ArrowDown", altKey: true });
    expect(row("src")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tree, { key: "End" });
    expect(row("README.md")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tree, { key: "Home" });
    expect(row("src")).toHaveAttribute("aria-selected", "true");
    expect(row("src")).toHaveAttribute("aria-expanded", "false");
    expect(row("src")).toHaveAttribute("aria-posinset", "1");
    expect(row("src")).toHaveAttribute("aria-setsize", "5");
  });

  it("shows control and direction characters in names visibly (F-T-M3-05-16)", async () => {
    setup({}, { "": [entry("x\u202Egnp.sh", "file")] });
    await waitFor(() => expect(names()).toHaveLength(1));
    expect(screen.getByRole("treeitem")).toHaveTextContent("x\ufffdgnp.sh");
  });

  it("renders only the visible window of a large directory (F-T-M3-05-06)", async () => {
    const many = Array.from({ length: 5000 }, (_, i) =>
      entry(`f${String(i).padStart(5, "0")}`, "file"),
    );
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(220);
    try {
      setup({}, { "": many });
      await waitFor(() => expect(names().length).toBeGreaterThan(0));
      expect(names().length).toBeLessThan(100);
      expect(names()[0]).toBe("f00000");
    } finally {
      clientHeight.mockRestore();
    }
  });
});

describe("ExplorerTree external drops (AC-M3-30)", () => {
  const pointAt = (el: Element | null) => {
    document.elementFromPoint = vi.fn(() => el);
  };
  const position = { x: 10, y: 10 };

  it("highlights the folder under the pointer and imports a drop there", async () => {
    const { ipc, drop, state } = setup();
    await waitFor(() => expect(names()).toContain("src"));
    pointAt(row("src").querySelector("span"));
    await drop({ enter: { position } });
    expect(row("src")).toHaveClass("explorer__row--drop-target");
    pointAt(row("README.md"));
    await drop({ over: { position } });
    expect(row("src")).not.toHaveClass("explorer__row--drop-target");
    expect(screen.getByRole("tree")).toHaveClass("explorer__tree--drop-target");
    await drop("leave");
    expect(screen.getByRole("tree")).not.toHaveClass("explorer__tree--drop-target");

    pointAt(row("src"));
    await drop({ drop: { token: "t1", names: ["dropped.txt"], position } });
    expect(ipc.fsImportDrop).toHaveBeenCalledWith("p1", "t1", "src");
    await waitFor(() => expect(state().expanded).toContain("src"));
    expect(ipc.dropDiscard).not.toHaveBeenCalled();
  });

  it("discards a drop outside the tree and reports items that were not copied", async () => {
    const { ipc, drop, services } = setup();
    await waitFor(() => expect(names()).toContain("src"));
    pointAt(document.body);
    await drop({ drop: { token: "t2", names: ["x"], position } });
    expect(ipc.dropDiscard).toHaveBeenCalledWith("t2");
    expect(ipc.fsImportDrop).not.toHaveBeenCalled();

    ipc.fsImportDrop.mockResolvedValueOnce({ copied: [], failed: ["a.txt: already exists"] });
    pointAt(screen.getByRole("tree"));
    await drop({ drop: { token: "t3", names: ["a.txt"], position } });
    expect(ipc.fsImportDrop).toHaveBeenCalledWith("p1", "t3", "");
    await waitFor(() =>
      expect(services.notify).toHaveBeenCalledWith("Could not copy a.txt: already exists"),
    );
  });

  it("shows progress of a long import", async () => {
    const { ipc, drop } = setup();
    await waitFor(() => expect(names()).toContain("src"));
    let finish!: (r: ImportResult) => void;
    ipc.fsImportDrop.mockImplementationOnce(() => new Promise<ImportResult>((r) => (finish = r)));
    pointAt(row("src"));
    await drop({ drop: { token: "t4", names: ["big"], position } });
    expect(screen.getByRole("status")).toHaveTextContent("Copying…");
    await drop({ progress: { token: "t4", copied: 120, total: 4000 } });
    expect(screen.getByRole("status")).toHaveTextContent("Copying 120 of 4000…");
    await act(async () => finish({ copied: ["src/big"], failed: [] }));
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("an inactive project's tree does not take drops", async () => {
    const { listeners } = setup({}, TREE, false);
    await waitFor(() => expect(names()).toContain("src"));
    expect(listeners.size).toBe(0);
  });
});

describe("ExplorerTree drop positions (F-T-M3-03-10)", () => {
  it("hit-tests the exact CSS position it receives", async () => {
    const { ipc, drop } = setup();
    await waitFor(() => expect(names()).toContain("src"));
    // A fake layout: y 0..21 is the first row (src), y 22..43 the second (out), below that the empty tree area.
    document.elementFromPoint = vi.fn((x: number, y: number) =>
      x < 0 || x > 200
        ? document.body
        : y < 22
          ? row("src")
          : y < 44
            ? row("out")
            : screen.getByRole("tree"),
    );
    await drop({ drop: { token: "a", names: ["f"], position: { x: 50, y: 10 } } });
    expect(ipc.fsImportDrop).toHaveBeenLastCalledWith("p1", "a", "src");
    await drop({ drop: { token: "b", names: ["f"], position: { x: 50, y: 30 } } });
    expect(ipc.fsImportDrop).toHaveBeenLastCalledWith("p1", "b", ""); // a link outside: its parent
    await drop({ drop: { token: "c", names: ["f"], position: { x: 50, y: 300 } } });
    expect(ipc.fsImportDrop).toHaveBeenLastCalledWith("p1", "c", "");
    await drop({ drop: { token: "d", names: ["f"], position: { x: 500, y: 10 } } });
    expect(ipc.dropDiscard).toHaveBeenCalledWith("d");
  });

  it("summarises several failed items in one notice", async () => {
    const { ipc, drop, services } = setup();
    await waitFor(() => expect(names()).toContain("src"));
    ipc.fsImportDrop.mockResolvedValueOnce({
      copied: [],
      failed: ["a: already exists", "b: already exists", "c: already exists", "d: already exists"],
    });
    document.elementFromPoint = vi.fn(() => row("src"));
    await drop({ drop: { token: "t", names: ["a"], position: { x: 1, y: 1 } } });
    await waitFor(() =>
      expect(services.notify).toHaveBeenCalledWith(
        "Could not copy 4 items: a: already exists; b: already exists; c: already exists; and 1 more",
      ),
    );
    expect(services.notify).toHaveBeenCalledTimes(1);
  });
});

describe("ExplorerTree folder changes (F-T-M3-07-06)", () => {
  it("re-lists a shown folder when a document was saved into it; ignores folders it does not show", async () => {
    const { ipc, changed } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    ipc.fsListDir.mockClear();
    await changed("src");
    expect(ipc.fsListDir).toHaveBeenCalledWith("p1", "src", false);
    ipc.fsListDir.mockClear();
    await changed("elsewhere");
    expect(ipc.fsListDir).not.toHaveBeenCalled();
  });
});

describe("ExplorerTree operations (T-M3-06)", () => {
  const menu = () => screen.getByRole("menu");
  const item = (name: string) => within(menu()).getByRole("menuitem", { name });
  /** The items' labels (their key hints are separate, UX-14). */
  const items = () =>
    within(menu())
      .getAllByRole("menuitem")
      .map((i) => i.firstElementChild?.textContent);

  it("the context menu lists the entries for a file and for empty space (AC-M3-15)", async () => {
    setup();
    await waitFor(() => expect(names()).toContain("README.md"));
    fireEvent.contextMenu(row("README.md"));
    expect(items()).toEqual([
      "New file",
      "New folder",
      "Rename",
      "Duplicate",
      "Move to trash",
      "Cut",
      "Copy",
      "Paste",
      "Copy path",
      "Copy relative path",
      "Reveal in file manager",
      "Open in terminal",
    ]);
    // The keys the tree answers to are shown and announced as the item's keys (UX-14).
    expect(item("Rename")).toHaveAttribute("aria-keyshortcuts", "F2");
    expect(item("Move to trash")).toHaveAttribute("aria-keyshortcuts", "Delete");
    expect(item("Cut")).toHaveTextContent("Ctrl+X");
    expect(item("Copy")).toHaveAttribute("aria-keyshortcuts", "Control+C");
    expect(item("Duplicate")).not.toHaveAttribute("aria-keyshortcuts");
    fireEvent.keyDown(menu(), { key: "Escape" });
    fireEvent.contextMenu(screen.getByRole("tree"));
    expect(items()).toEqual([
      "New file",
      "New folder",
      "Paste",
      "Copy path",
      "Copy relative path",
      "Reveal in file manager",
      "Open in terminal",
    ]);
  });

  it("Show Git history opens the history of a file, a folder or the project folder (T-INV-36)", async () => {
    const { services } = setup({ expanded: ["src"] });
    const openHistory = vi.fn();
    services.openHistory = openHistory;
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.contextMenu(row("src/main.rs"));
    expect(items()).toContain("Show Git history");
    fireEvent.click(item("Show Git history"));
    expect(openHistory).toHaveBeenLastCalledWith("p1", "src/main.rs");
    fireEvent.contextMenu(row("src"));
    fireEvent.click(item("Show Git history"));
    expect(openHistory).toHaveBeenLastCalledWith("p1", "src");
    fireEvent.contextMenu(screen.getByRole("tree"));
    fireEvent.click(item("Show Git history"));
    expect(openHistory).toHaveBeenLastCalledWith("p1", "");
  });

  it("New file in a folder: name field, Enter creates and opens it; an existing name keeps the field", async () => {
    const { ipc, services } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.contextMenu(row("src/main.rs"));
    fireEvent.click(item("New file"));
    const input = screen.getByRole("textbox", { name: "Name of the new file" });
    fireEvent.change(input, { target: { value: "main.rs" } });
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    expect(screen.getByRole("alert")).toHaveTextContent("already exists");
    fireEvent.change(input, { target: { value: "lib2.rs" } });
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    expect(ipc.fsCreateFile).toHaveBeenLastCalledWith("p1", "src", "lib2.rs");
    await waitFor(() => expect(names()).toContain("src/lib2.rs"));
    expect(services.openFile).toHaveBeenCalledWith("p1", "src/lib2.rs");
  });

  it("Move to trash asks first (AC-M3-15)", async () => {
    const { ipc } = setup();
    await waitFor(() => expect(names()).toContain("README.md"));
    fireEvent.contextMenu(row("README.md"));
    fireEvent.click(item("Move to trash"));
    const dialog = screen.getByRole("alertdialog", { name: "Move README.md to the trash?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(ipc.fsTrash).not.toHaveBeenCalled();
    fireEvent.click(row("README.md"));
    fireEvent.keyDown(screen.getByRole("tree"), { key: "Delete" });
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", { name: "Move to trash" }),
      ),
    );
    expect(ipc.fsTrash).toHaveBeenCalledWith("p1", "README.md");
    await waitFor(() => expect(names()).not.toContain("README.md"));
  });

  it("Cut then Paste moves (tabs follow); Copy then Paste into the same folder duplicates (AC-M3-36)", async () => {
    const { ipc, services } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.contextMenu(row("README.md"));
    expect(item("Paste")).toBeDisabled(); // nothing cut or copied (AC-M3-36)
    fireEvent.click(item("Cut"));
    expect(row("README.md")).toHaveClass("explorer__row--cut");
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

  it("Copy path, Copy relative path, Reveal and Open in terminal (AC-M3-37)", async () => {
    const { ipc } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.contextMenu(row("src/main.rs"));
    fireEvent.click(item("Copy path"));
    expect(ipc.clipboardWrite).toHaveBeenLastCalledWith("clipboard", "/home/u/proj/src/main.rs");
    fireEvent.contextMenu(row("src/main.rs"));
    fireEvent.click(item("Copy relative path"));
    expect(ipc.clipboardWrite).toHaveBeenLastCalledWith("clipboard", "src/main.rs");
    fireEvent.contextMenu(row("src/main.rs"));
    fireEvent.click(item("Reveal in file manager"));
    expect(ipc.revealInFileManager).toHaveBeenCalledWith("p1", "src/main.rs");
    fireEvent.contextMenu(row("src/main.rs"));
    fireEvent.click(item("Open in terminal"));
    expect(ipc.terminalCd).toHaveBeenCalledWith("p1", "src"); // a file's folder
  });

  it("a busy terminal is reported, nothing else happens (AC-M3-37)", async () => {
    const { ipc, services } = setup();
    await waitFor(() => expect(names()).toContain("src"));
    ipc.terminalCd.mockRejectedValueOnce(
      new IpcError(
        "Unavailable",
        "the Personal terminal is busy with a command; nothing was typed",
      ),
    );
    fireEvent.contextMenu(row("src"));
    await act(async () => fireEvent.click(item("Open in terminal")));
    expect(services.notify).toHaveBeenCalledWith(
      "Could not open src in the terminal: the Personal terminal is busy with a command; nothing was typed",
    );
  });

  it("dragging a row onto a folder moves it; onto its own folder is refused with a message (AC-M3-35)", async () => {
    const { ipc, services } = setup();
    await waitFor(() => expect(names()).toContain("src"));
    const dragTo = async (from: string, overEl: Element) => {
      document.elementFromPoint = vi.fn(() => overEl);
      fireEvent.pointerDown(row(from), { button: 0, clientX: 5, clientY: 5 });
      fireEvent.pointerMove(window, { clientX: 30, clientY: 40, buttons: 1 });
      await act(async () => fireEvent.pointerUp(window, { clientX: 30, clientY: 40 }));
    };
    await dragTo("README.md", row("src"));
    expect(ipc.fsMove).toHaveBeenCalledWith("p1", "README.md", "src");
    expect(services.pathMoved).toHaveBeenCalledWith("p1", "README.md", "src/README.md");
    ipc.fsMove.mockClear();
    await dragTo("src", row("src"));
    expect(ipc.fsMove).not.toHaveBeenCalled();
    expect(services.notify).toHaveBeenCalledWith("A folder cannot be moved into itself.");
    // A small movement is a click, not a drag.
    document.elementFromPoint = vi.fn(() => row("src"));
    fireEvent.pointerDown(row("a.test.ts"), { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(window, { clientX: 6, clientY: 6, buttons: 1 });
    fireEvent.pointerUp(window, { clientX: 6, clientY: 6 });
    expect(ipc.fsMove).not.toHaveBeenCalled();
  });

  it("a folder hovered during a drag expands after a moment; Escape cancels the drag (AC-M3-35)", async () => {
    const { ipc, state } = setup();
    await waitFor(() => expect(names()).toContain("src"));
    vi.useFakeTimers();
    try {
      document.elementFromPoint = vi.fn(() => row("src"));
      fireEvent.pointerDown(row("README.md"), { button: 0, clientX: 5, clientY: 5 });
      fireEvent.pointerMove(window, { clientX: 30, clientY: 40, buttons: 1 });
      expect(row("src")).toHaveClass("explorer__row--drop-target");
      act(() => vi.advanceTimersByTime(650));
      expect(state().expanded).toContain("src");
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.pointerUp(window, { clientX: 30, clientY: 40 });
      expect(ipc.fsMove).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ExplorerTree create field", () => {
  it("Enter followed by the field's blur creates once and leaves the keyboard to the tree", async () => {
    const { ipc, tree } = setup();
    await waitFor(() => expect(names()).toContain("README.md"));
    fireEvent.contextMenu(tree);
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "New folder" }));
    const input = screen.getByRole("textbox", { name: "Name of the new folder" });
    fireEvent.change(input, { target: { value: "lib2" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.blur(input);
    });
    expect(ipc.fsCreateDir).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(names()).toContain("lib2"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(tree).toHaveFocus();
  });
});

describe("ExplorerTree operations, review fixes (T-M3-06)", () => {
  const menu = () => screen.getByRole("menu");
  const item = (name: string) => within(menu()).getByRole("menuitem", { name });

  it("Shift+F10 opens the menu for the selected row; closing it returns the focus to the tree (F-T-M3-06-07)", async () => {
    const { tree } = setup();
    await waitFor(() => expect(names()).toContain("README.md"));
    fireEvent.click(row("README.md"));
    tree.focus();
    fireEvent.keyDown(tree, { key: "F10", shiftKey: true });
    expect(item("Rename")).toBeInTheDocument();
    fireEvent.keyDown(menu(), { key: "Escape" });
    await waitFor(() => expect(tree).toHaveFocus());
    fireEvent.keyDown(tree, { key: "ContextMenu" });
    expect(item("Cut")).toBeInTheDocument();
  });

  it("the trash question focuses Cancel, so Delete then Enter does not trash (F-T-M3-06-10)", async () => {
    const { tree } = setup();
    await waitFor(() => expect(names()).toContain("README.md"));
    fireEvent.click(row("README.md"));
    fireEvent.keyDown(tree, { key: "Delete" });
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    // Cancel: back to the tree once the question is gone (not the page body).
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(tree).toHaveFocus());
  });

  it("a drag released outside the tree does not swallow the next click (F-T-M3-06-04)", async () => {
    const { services } = setup();
    await waitFor(() => expect(names()).toContain("README.md"));
    document.elementFromPoint = vi.fn(() => document.body);
    fireEvent.pointerDown(row("README.md"), { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 300, buttons: 1 });
    await act(async () => fireEvent.pointerUp(window, { clientX: 300, clientY: 300 }));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    fireEvent.click(row("a.test.ts"));
    expect(services.openFile).toHaveBeenCalledWith("p1", "a.test.ts", { preview: true });
  });

  it("a lost release ends the drag: moving without a button down moves nothing (F-T-M3-06-05)", async () => {
    const { ipc } = setup();
    await waitFor(() => expect(names()).toContain("src"));
    document.elementFromPoint = vi.fn(() => row("src"));
    fireEvent.pointerDown(row("README.md"), { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(window, { clientX: 30, clientY: 40, buttons: 1 });
    expect(row("src")).toHaveClass("explorer__row--drop-target");
    fireEvent.pointerMove(window, { clientX: 31, clientY: 41, buttons: 0 });
    expect(row("src")).not.toHaveClass("explorer__row--drop-target");
    await act(async () => fireEvent.pointerUp(window, { clientX: 31, clientY: 41 }));
    expect(ipc.fsMove).not.toHaveBeenCalled();
  });

  it("a cut entry follows a rename of its folder; a refused move is reported (F-T-M3-06-08)", async () => {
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

describe("ExplorerTree multi-select and keys (T-INV-60, UX-14)", () => {
  const menu = () => screen.getByRole("menu");
  const item = (name: string) => within(menu()).getByRole("menuitem", { name });
  const labels = () =>
    within(menu())
      .getAllByRole("menuitem")
      .map((i) => i.firstElementChild?.textContent);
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
    // Shift+click: from the anchor (the last Ctrl+clicked row) to the clicked one.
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

  it("one notice names the entries that could not be trashed", async () => {
    const { ipc, services } = setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    ipc.fsTrash.mockRejectedValue(new IpcError("Io", "no trash here"));
    fireEvent.click(row("a.test.ts"));
    fireEvent.click(row("README.md"), { shiftKey: true });
    key("Delete");
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: "Move 2 items to trash",
        }),
      ),
    );
    expect(services.notify).toHaveBeenCalledWith(
      "Could not move 2 items to the trash (a.test.ts, README.md): no trash here",
    );
  });

  it("the menu of a multi-selection acts on all of it; a row outside it is selected alone", async () => {
    const { ipc } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.click(row("src/main.rs"));
    fireEvent.click(row("README.md"), { ctrlKey: true });
    fireEvent.contextMenu(row("src/main.rs"));
    expect(labels()).toEqual([
      "Move 2 items to trash",
      "Cut",
      "Copy",
      "Copy paths",
      "Copy relative paths",
    ]);
    fireEvent.click(item("Copy relative paths"));
    expect(ipc.clipboardWrite).toHaveBeenLastCalledWith("clipboard", "src/main.rs\nREADME.md");
    fireEvent.contextMenu(row("README.md"));
    fireEvent.click(item("Copy paths"));
    expect(ipc.clipboardWrite).toHaveBeenLastCalledWith(
      "clipboard",
      "/home/u/proj/src/main.rs\n/home/u/proj/README.md",
    );
    expect(chosen()).toEqual(["src/main.rs", "README.md"]);
    fireEvent.contextMenu(row("a.test.ts"));
    expect(chosen()).toEqual(["a.test.ts"]);
    expect(labels()).toContain("Rename");
  });

  it("Cut several, Paste into a folder moves them all and selects them; Copy several, Paste copies them", async () => {
    const { ipc, services } = setup({ expanded: ["src"] });
    await waitFor(() => expect(names()).toContain("src/main.rs"));
    fireEvent.click(row("a.test.ts"));
    fireEvent.click(row("README.md"), { shiftKey: true });
    key("x", { ctrlKey: true });
    expect(row("a.test.ts")).toHaveClass("explorer__row--cut");
    expect(row("README.md")).toHaveClass("explorer__row--cut");
    fireEvent.contextMenu(row("src/lib"));
    await act(async () => fireEvent.click(item("Paste")));
    expect(ipc.fsMove.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ["a.test.ts", "src/lib"],
      ["README.md", "src/lib"],
    ]);
    expect(services.pathMoved).toHaveBeenCalledWith("p1", "README.md", "src/lib/README.md");
    await waitFor(() => expect(names()).toContain("src/lib/README.md"));
    expect(chosen()).toEqual(["src/lib/a.test.ts", "src/lib/README.md"]);

    key("c", { ctrlKey: true });
    fireEvent.click(row("out"));
    await act(async () => key("v", { ctrlKey: true }));
    expect(ipc.fsCopy.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ["src/lib/a.test.ts", ""],
      ["src/lib/README.md", ""],
    ]);
    await waitFor(() => expect(names()).toContain("README.md"));
  });

  it("dragging a selected row moves the whole selection; one refusal refuses all", async () => {
    const { ipc, services } = setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    const dragTo = async (from: string, overEl: Element) => {
      document.elementFromPoint = vi.fn(() => overEl);
      fireEvent.pointerDown(row(from), { button: 0, clientX: 5, clientY: 5 });
      fireEvent.pointerMove(window, { clientX: 30, clientY: 40, buttons: 1 });
      await act(async () => fireEvent.pointerUp(window, { clientX: 30, clientY: 40 }));
    };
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

  it("type-ahead goes to the next name starting with the typed text; PageDown / PageUp move by a page", async () => {
    const { tree } = setup();
    await waitFor(() => expect(names()).toHaveLength(5));
    key("r");
    expect(chosen()).toEqual(["README.md"]);
    key("l");
    // "rl" matches nothing: the selection stays.
    expect(chosen()).toEqual(["README.md"]);
    await new Promise((r) => setTimeout(r, 750));
    key("L");
    expect(chosen()).toEqual(["link"]);
    // A page is the rows the tree shows, less one: 3 rows of 22 px here.
    Object.defineProperty(tree, "clientHeight", { configurable: true, value: 66 });
    key("Home");
    key("PageDown");
    expect(chosen()).toEqual(["link"]);
    key("PageDown", { shiftKey: true });
    expect(chosen()).toEqual(["link", "a.test.ts", "README.md"]);
    key("PageUp");
    expect(chosen()).toEqual(["link"]);
  });

  it("Ctrl+F in the tree goes to the Search in files field", async () => {
    setup({}, TREE, true, true);
    await waitFor(() => expect(names()).toHaveLength(5));
    key("f", { ctrlKey: true });
    expect(screen.getByRole("searchbox", { name: "Search in files" })).toHaveFocus();
  });
});

describe("search in files (T-M3-11, AC-M3-38, -39)", () => {
  const hit = (path: string, line: number, snippet = "let needle = 1"): SearchHit => ({
    path,
    line,
    column: [4, 10],
    snippet,
    highlights: [[4, 10]],
    cutStart: false,
    cutEnd: false,
  });
  const field = () => screen.getByRole("searchbox", { name: "Search in files" });
  const results = () => screen.queryByRole("tree", { name: "Search results" });

  it("searches 250 ms after typing 2+ characters, never for fewer", async () => {
    const { ipc } = setup({}, TREE, true, true);
    fireEvent.change(field(), { target: { value: "n" } });
    await new Promise((r) => setTimeout(r, 350));
    expect(ipc.searchStart).not.toHaveBeenCalled();
    fireEvent.change(field(), { target: { value: "ne" } });
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searchStart).toHaveBeenCalledTimes(1));
    expect(ipc.searches[0]).toMatchObject({ query: "needle", showExcluded: false });
  });

  it("shows the tree filtered to folders with hits, one row per hit, with the match highlighted", async () => {
    const { ipc, tree } = setup({}, TREE, true, true);
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    act(() => ipc.searches[0]!.handlers.onHits([hit("src/main.rs", 3), hit("src/lib/x.rs", 7)]));
    act(() => ipc.searches[0]!.handlers.onHits([hit("src/main.rs", 9, "needle again")]));
    expect(screen.getByRole("status")).toHaveTextContent("Searching…");
    act(() =>
      ipc.searches[0]!.handlers.onDone({ limited: false, cancelled: false, filesSearched: 4 }),
    );
    expect(screen.getByRole("status")).toHaveTextContent("3 hits");
    expect(tree).not.toBeVisible();
    const rows = within(results()!).getAllByRole("treeitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      "src",
      "lib",
      "x.rs:7let needle = 1",
      "main.rs:3let needle = 1",
      "main.rs:9needle again",
    ]);
    expect(rows[1]).toHaveAttribute("aria-expanded", "true");
    expect(rows[2]!.querySelector("mark")).toHaveTextContent("needle");
  });

  it("No results and the limit notice", async () => {
    const { ipc } = setup({}, TREE, true, true);
    fireEvent.change(field(), { target: { value: "zz" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    act(() =>
      ipc.searches[0]!.handlers.onDone({ limited: false, cancelled: false, filesSearched: 4 }),
    );
    expect(screen.getByRole("status")).toHaveTextContent("No results");
    fireEvent.change(field(), { target: { value: "zzz" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(2));
    act(() => ipc.searches[1]!.handlers.onHits([hit("README.md", 1)]));
    // A late message of the old search is ignored.
    act(() => ipc.searches[0]!.handlers.onHits([hit("old.md", 1)]));
    act(() =>
      ipc.searches[1]!.handlers.onDone({ limited: true, cancelled: false, filesSearched: 4 }),
    );
    expect(screen.getByRole("status")).toHaveTextContent("The search stopped at its limit");
    expect(within(results()!).getAllByRole("treeitem")).toHaveLength(1);
  });

  it("files open with unsaved changes are searched in their text: their hits replace the disk's, marked (T-INV-65, DOC-29)", async () => {
    const { ipc, services } = setup({}, TREE, true, true);
    services.unsavedTexts = vi.fn(() => [
      { path: "src/main.rs", text: "fn main() {}\n// moved needle here" },
      { path: "README.md", text: "no match now" },
    ]);
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    expect(services.unsavedTexts).toHaveBeenCalledWith("p1");
    // The disk's hits of those files are stale: replaced, also when they arrive later.
    act(() =>
      ipc.searches[0]!.handlers.onHits([
        hit("src/main.rs", 3),
        hit("README.md", 1),
        hit("src/lib/x.rs", 7),
      ]),
    );
    act(() =>
      ipc.searches[0]!.handlers.onDone({ limited: false, cancelled: false, filesSearched: 4 }),
    );
    const rows = within(results()!).getAllByRole("treeitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      "src",
      "lib",
      "x.rs:7let needle = 1",
      "main.rs:2unsaved// moved needle here",
    ]);
    expect(rows[3]).toHaveAccessibleName("main.rs, line 2, unsaved changes: // moved needle here");
    expect(rows[2]!.querySelector(".search-results__unsaved")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "2 hits. 2 open documents were searched with their unsaved changes.",
    );
  });

  it("F5 lists the tree again and re-checks the open documents (T-INV-65, DOC-28)", async () => {
    const { services, refresh } = setup();
    services.recheckDocuments = vi.fn();
    await waitFor(() => expect(row("src")).toBeInTheDocument());
    refresh();
    expect(services.recheckDocuments).toHaveBeenCalledWith("p1");
  });

  it("a hit opens; Esc restores the tree with its expansion plus the revealed file, selected", async () => {
    const { ipc, services, state } = setup({ expanded: ["link"] }, TREE, true, true);
    await waitFor(() => expect(row("link/y.md")).toBeInTheDocument());
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    const h = hit("src/lib/x.rs", 7);
    act(() => ipc.searches[0]!.handlers.onHits([h]));
    fireEvent.click(within(results()!).getByRole("treeitem", { name: /x\.rs, line 7/ }));
    expect(services.openHit).toHaveBeenCalledWith("p1", h);
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(results()).toBeNull();
    expect(field()).toHaveValue("");
    expect(ipc.searchCancel).toHaveBeenCalledWith("s1");
    await waitFor(() => expect(row("src/lib/x.rs")).toHaveAttribute("aria-selected", "true"));
    expect(state().expanded).toEqual(["link", "src", "src/lib"]);
  });

  it("a hit in a folder newer than the tree's listings is still revealed", async () => {
    const { ipc } = setup({}, TREE, true, true);
    await waitFor(() => expect(row("src")).toBeInTheDocument());
    ipc.dirs[""] = [...ipc.dirs[""]!, entry("fresh", "dir")];
    ipc.dirs["fresh"] = [entry("fresh/new.md", "file")];
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    act(() => ipc.searches[0]!.handlers.onHits([hit("fresh/new.md", 1)]));
    fireEvent.click(within(results()!).getByRole("treeitem", { name: /new\.md/ }));
    fireEvent.keyDown(field(), { key: "Escape" });
    await waitFor(() => expect(row("fresh/new.md")).toHaveAttribute("aria-selected", "true"));
  });

  it("keyboard: ↓ from the field into the results, ↓/↑ between hits, Enter opens, Esc ends", async () => {
    const { ipc, services } = setup({}, TREE, true, true);
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    act(() => ipc.searches[0]!.handlers.onHits([hit("a.md", 1), hit("b.md", 2)]));
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    const list = results()!;
    expect(list).toHaveFocus();
    fireEvent.focus(list);
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(services.openHit).toHaveBeenCalledWith("p1", expect.objectContaining({ path: "b.md" }));
    fireEvent.keyDown(list, { key: "Escape" });
    expect(results()).toBeNull();
    expect(field()).toHaveFocus();
  });

  it("a tab switch selects the file's row when it is in the tree, and expands nothing (D-038, F-M3-R-05)", async () => {
    const { activateFile, state } = setup({ expanded: ["src"] }, TREE, true, true);
    await waitFor(() => expect(row("src/main.rs")).toBeInTheDocument());
    activateFile("src/main.rs");
    expect(row("src/main.rs")).toHaveAttribute("aria-selected", "true");
    activateFile("src/lib/x.rs"); // inside a collapsed folder
    expect(state().expanded).toEqual(["src"]);
    expect(row("src/main.rs")).toHaveAttribute("aria-selected", "true");
  });

  it("the first click on a hit opens that hit, not the first one (F-T-M3-11-01)", async () => {
    const { ipc, services } = setup({}, TREE, true, true);
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    act(() => ipc.searches[0]!.handlers.onHits([hit("a.md", 1), hit("b.md", 2), hit("c.md", 3)]));
    const list = results()!;
    const target = within(list).getByRole("treeitem", { name: /c\.md/ });
    fireEvent.mouseDown(target);
    fireEvent.focus(list);
    // Focus from the pointer selects nothing (selecting the first hit would scroll the list under the pointer).
    expect(list.querySelector("[aria-selected='true']")).toBeNull();
    fireEvent.click(target);
    expect(services.openHit).toHaveBeenCalledTimes(1);
    expect(services.openHit).toHaveBeenCalledWith("p1", expect.objectContaining({ path: "c.md" }));
    expect(target).toHaveAttribute("aria-selected", "true");
  });

  it("a search stopped by the backend says so (F-T-M3-11-09)", async () => {
    const { ipc } = setup({}, TREE, true, true);
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    act(() => ipc.searches[0]!.handlers.onHits([hit("a.md", 1)]));
    act(() =>
      ipc.searches[0]!.handlers.onDone({ limited: false, cancelled: true, filesSearched: 1 }),
    );
    expect(screen.getByRole("status")).toHaveTextContent("The search was stopped: 1 hit so far.");
  });

  it("✕ clears; Show excluded searches excluded files too", async () => {
    const { ipc } = setup({ showExcluded: true }, TREE, true, true);
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    expect(ipc.searches[0]!.showExcluded).toBe(true);
    act(() => ipc.searches[0]!.handlers.onHits([hit("a.md", 1)]));
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(results()).toBeNull();
  });
});

describe("search scope (TASK-000102)", () => {
  afterEach(resetSearchScopes);
  const field = () => screen.getByRole("searchbox", { name: "Search in files" });
  const chip = () => screen.getByRole("button", { name: /^Folder searched: / });
  const options = () =>
    within(screen.getByRole("listbox", { name: "Folders" }))
      .queryAllByRole("option")
      .map((o) => o.getAttribute("aria-label"));

  it("the scope bar shows the whole project while there is a query; none without one", async () => {
    const { ipc } = setup({}, TREE, true, true);
    expect(screen.queryByRole("button", { name: /^Folder searched: / })).toBeNull();
    fireEvent.change(field(), { target: { value: "needle" } });
    expect(chip()).toHaveAccessibleName("Folder searched: Whole project. Choose another folder");
    expect(screen.queryByRole("button", { name: "Search the whole project" })).toBeNull();
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    expect(ipc.searches[0]!.scope).toBe("");
  });

  it("Search in folder… on a folder searches there; ✕ goes back to the whole project", async () => {
    const { ipc } = setup({}, TREE, true, true);
    await waitFor(() => expect(names()).toContain("README.md"));
    fireEvent.contextMenu(row("README.md"));
    expect(screen.queryByRole("menuitem", { name: "Search in folder…" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.contextMenu(row("src"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Search in folder…" }));
    await waitFor(() => expect(field()).toHaveFocus());
    expect(chip()).toHaveAccessibleName("Folder searched: src. Choose another folder");
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    expect(ipc.searches[0]!.scope).toBe("src");
    // The whole project again: a new search, the focus on the chip (the ✕ is gone).
    fireEvent.click(screen.getByRole("button", { name: "Search the whole project" }));
    await waitFor(() => expect(ipc.searches).toHaveLength(2));
    expect(ipc.searches[1]!.scope).toBe("");
    expect(chip()).toHaveFocus();
    expect(chip()).toHaveAccessibleName("Folder searched: Whole project. Choose another folder");
  });

  it("the picker lists the folders holding files; typing filters, Enter chooses, Esc closes", async () => {
    const { ipc } = setup({}, TREE, true, true);
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    fireEvent.click(chip());
    const filter = screen.getByRole("combobox", { name: "Filter folders" });
    expect(filter).toHaveFocus();
    expect(chip()).toHaveAttribute("aria-expanded", "true");
    await waitFor(() =>
      expect(options()).toEqual(["Whole project, searched now", "link", "src", "src/lib"]),
    );
    expect(ipc.fsListFiles).toHaveBeenCalledWith("p1", false);
    // The keyboard starts on the current scope.
    expect(filter).toHaveAttribute("aria-activedescendant", screen.getAllByRole("option")[0]!.id);
    fireEvent.change(filter, { target: { value: "LIB" } });
    expect(options()).toEqual(["src/lib"]);
    fireEvent.keyDown(filter, { key: "Enter" });
    expect(screen.queryByRole("listbox", { name: "Folders" })).toBeNull();
    expect(chip()).toHaveFocus();
    expect(chip()).toHaveAccessibleName("Folder searched: src/lib. Choose another folder");
    await waitFor(() => expect(ipc.searches).toHaveLength(2));
    expect(ipc.searches[1]!.scope).toBe("src/lib");
    // Again: ↓ moves, Esc closes without a change.
    fireEvent.click(chip());
    const again = screen.getByRole("combobox", { name: "Filter folders" });
    await waitFor(() => expect(options()).toContain("src/lib, searched now"));
    fireEvent.change(again, { target: { value: "zzz" } });
    expect(screen.getByText("No folder matches.")).toBeInTheDocument();
    fireEvent.keyDown(again, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Folders" })).toBeNull();
    expect(chip()).toHaveFocus();
    expect(searchScope("p1")).toBe("src/lib");
    // A click on an option chooses it.
    fireEvent.click(chip());
    await waitFor(() => expect(options()).toContain("src"));
    fireEvent.click(screen.getByRole("option", { name: "src" }));
    expect(searchScope("p1")).toBe("src");
  });

  it("is kept for the project: shown without a query, and unsaved documents outside it are not searched", async () => {
    setSearchScope("p1", "src");
    const { ipc, services } = setup({}, TREE, true, true);
    expect(chip()).toHaveAccessibleName("Folder searched: src. Choose another folder");
    services.unsavedTexts = vi.fn(() => [
      { path: "src/main.rs", text: "a needle" },
      { path: "README.md", text: "a needle" },
    ]);
    fireEvent.change(field(), { target: { value: "needle" } });
    await waitFor(() => expect(ipc.searches).toHaveLength(1));
    expect(ipc.searches[0]!.scope).toBe("src");
    act(() =>
      ipc.searches[0]!.handlers.onDone({ limited: false, cancelled: false, filesSearched: 2 }),
    );
    const results = screen.getByRole("tree", { name: "Search results" });
    expect(
      within(results)
        .getAllByRole("treeitem")
        .map((r) => r.getAttribute("data-path")),
    ).toEqual([null, "src/main.rs"]);
    expect(screen.getByRole("status")).toHaveTextContent(
      "1 hit. 1 open document was searched with its unsaved changes.",
    );
  });

  it("a folder renamed in the tree takes the scope along", async () => {
    setSearchScope("p1", "src/lib");
    const { services } = setup({}, TREE, true, true);
    await waitFor(() => expect(names()).toContain("src"));
    fireEvent.click(row("src"));
    fireEvent.keyDown(screen.getByRole("tree", { name: "Files" }), { key: "F2" });
    const input = screen.getByRole("textbox", { name: "New name for src" });
    fireEvent.change(input, { target: { value: "lib2" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(services.pathMoved).toHaveBeenCalledWith("p1", "src", "lib2");
    expect(searchScope("p1")).toBe("lib2/lib");
    expect(chip()).toHaveAccessibleName("Folder searched: lib2/lib. Choose another folder");
  });
});
