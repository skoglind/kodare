// T-UX-02 / TASK-000088 — the Explorer's "Worktrees" list (D-195, DEC-000039) against a fake backend: shown once the
// repository has a linked worktree, this project first, each row with its name, markers, what is checked out and
// where; a click opens the worktree as a project tab (not this project, not a missing one), no file trees; a worktree
// inside the project carries its branch badge in the project tree and is shown there from the menu; the menu (open
// as a project tab, show in Files, reveal, copy path); the list read again after the repository changed.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DirEntry, DirListing, Worktree, WorktreeList } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import type { ExplorerState } from "../../state/projects";
import type { ExplorerServices, WorktreeServices } from "./ExplorerHost";
import { ExplorerPanel } from "./ExplorerPanel";
import { DELAY_MS } from "./useWorktrees";

afterEach(cleanup);

const entry = (path: string, kind: DirEntry["kind"]): DirEntry => ({
  name: path.split("/").pop()!,
  path,
  kind,
  symlink: false,
  outsideRoot: false,
  broken: false,
  excluded: false,
});

const PROJECT: Record<string, DirEntry[]> = {
  "": [entry("wt", "dir"), entry("src", "dir"), entry("README.md", "file")],
  wt: [entry("wt/inner", "dir")],
};

const wt = (patch: Partial<Worktree>): Worktree => ({
  path: "/home/u/proj",
  branch: "main",
  head: "1a2b3c4d",
  detached: false,
  bare: false,
  main: true,
  locked: null,
  prunable: null,
  current: true,
  inside: "",
  browsable: true,
  ...patch,
});
const MAIN = wt({});
const INNER = wt({
  path: "/home/u/proj/wt/inner",
  branch: "feature/x",
  main: false,
  current: false,
  inside: "wt/inner",
  locked: "busy",
});
const BESIDE_WT = wt({
  path: "/home/u/proj-e2e",
  branch: null,
  detached: true,
  main: false,
  current: false,
  inside: null,
});
const GONE = wt({
  path: "/home/u/old",
  branch: "old",
  main: false,
  current: false,
  inside: null,
  browsable: false,
  prunable: "gitdir file points to non-existent location",
});
const list = (...worktrees: Worktree[]): WorktreeList => ({
  kind: "worktrees",
  worktrees,
  limited: false,
});

function setup(initial: WorktreeList, explorer: Partial<ExplorerState> = {}) {
  let current = initial;
  const changeListeners = new Set<() => void>();
  const fsListDir = vi.fn(async (_id: string, path: string): Promise<DirListing> => {
    const entries = PROJECT[path];
    if (!entries) throw new IpcError("NotFound", `${path} does not exist`);
    return { entries, limited: false };
  });
  const ipc = {
    fsListDir,
    fsRename: vi.fn(async () => "x"),
    fsImportDrop: vi.fn(async () => ({ copied: [], failed: [] })),
    dropDiscard: vi.fn(async () => undefined),
    fsCreateFile: vi.fn(async () => "x"),
    fsCreateDir: vi.fn(async () => "x"),
    fsTrash: vi.fn(async () => undefined),
    fsMove: vi.fn(async () => "x"),
    fsCopy: vi.fn(async () => "x"),
    fsDuplicate: vi.fn(async () => "x"),
    revealInFileManager: vi.fn(async () => undefined),
    terminalCd: vi.fn(async () => undefined),
    clipboardWrite: vi.fn(async () => undefined),
    searchStart: vi.fn(async () => "s"),
    searchCancel: vi.fn(async () => undefined),
    fsListFiles: vi.fn(async () => ({ files: [], limited: false })),
  };
  const worktrees: WorktreeServices = {
    list: vi.fn(async () => current),
    changes: (_id, l) => {
      changeListeners.add(l);
      return () => void changeListeners.delete(l);
    },
    reveal: vi.fn(async () => undefined),
    openProject: vi.fn(),
  };
  const services: ExplorerServices = {
    ipc,
    worktrees,
    drops: { subscribe: () => () => {} },
    notify: vi.fn(),
    selected: vi.fn(),
    openFile: vi.fn(),
    openHit: vi.fn(async () => true),
    pathMoved: vi.fn(),
  };
  let state: ExplorerState = { expanded: [], showExcluded: false, ...explorer };
  function Harness() {
    const [s, set] = useState(state);
    return (
      <ExplorerPanel
        projectId="p1"
        root="/home/u/proj"
        explorer={s}
        services={services}
        updateExplorer={(_id, fn) =>
          set((x) => {
            state = fn(x);
            return state;
          })
        }
      />
    );
  }
  render(<Harness />);
  const change = (next: WorktreeList) => {
    current = next;
    act(() => changeListeners.forEach((l) => l()));
  };
  return { ipc, worktrees, services, change, state: () => state };
}

const group = () => screen.getByRole("region", { name: /Worktrees/ });
const row = (name: RegExp) => within(group()).getByRole("button", { name });
const rowNames = () =>
  within(group())
    .getAllByRole("listitem")
    .map((li) => li.querySelector(".worktrees-node__name")?.textContent);

describe("the Worktrees list", () => {
  beforeEach(() => vi.useRealTimers());

  it("is not shown for a repository without linked worktrees", async () => {
    const { worktrees } = setup(list(MAIN));
    await waitFor(() => expect(worktrees.list).toHaveBeenCalledWith("p1"));
    await screen.findByRole("treeitem", { name: "README.md" });
    expect(screen.queryByRole("region", { name: /Worktrees/ })).toBeNull();
  });

  it("lists every worktree, this project first: name, markers, what is checked out and where", async () => {
    // The project is a linked worktree here: it comes first, the main worktree next, then Git's order.
    const project = wt({ ...INNER, current: true });
    const main = wt({ ...MAIN, current: false });
    setup(list(main, BESIDE_WT, GONE, project));
    await screen.findByRole("region", { name: /Worktrees/ });
    expect(within(group()).getByRole("button", { name: /^Worktrees\s*proj\s*4$/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(rowNames()).toEqual(["inner", "proj", "proj-e2e", "old"]);
    expect(row(/^inner, /)).toHaveAccessibleName(
      "inner, branch feature/x, this project, locked: busy, at wt/inner",
    );
    expect(row(/^inner, /)).toHaveAttribute("aria-current", "true");
    expect(row(/^proj, /)).toHaveAccessibleName("proj, branch main, main worktree");
    expect(row(/^proj-e2e, /)).toHaveAccessibleName(
      "proj-e2e, detached at 1a2b3c4, at ../proj-e2e",
    );
    expect(row(/^old, /)).toHaveAccessibleName(
      "old, branch old, its folder is missing: gitdir file points to non-existent location, at ../old",
    );
    // What is shown: markers only for what stands out (no "linked"), then the checkout and the place.
    const markers = (name: RegExp) =>
      [...row(name).querySelectorAll("[data-badge]")].map(
        (b) => `${b.className.replace("explorer__badge explorer__badge--", "")}:${b.textContent}`,
      );
    expect(markers(/^inner, /)).toEqual(["accent:this project", "caution:locked"]);
    expect(markers(/^proj, /)).toEqual(["plain:main worktree"]);
    expect(markers(/^proj-e2e, /)).toEqual([]);
    expect(markers(/^old, /)).toEqual(["caution:missing"]);
    const detail = (name: RegExp) =>
      [...row(name).querySelectorAll(".worktrees-node__detail > span")].map((s) => s.textContent);
    expect(detail(/^inner, /)).toEqual(["⎇ feature/x", "wt/inner"]);
    expect(detail(/^proj, /)).toEqual(["⎇ main"]);
    expect(detail(/^proj-e2e, /)).toEqual(["detached at 1a2b3c4", "../proj-e2e"]);
    // A list, not a tree: nothing expands.
    for (const name of [/^inner, /, /^proj, /, /^proj-e2e, /, /^old, /])
      expect(row(name)).not.toHaveAttribute("aria-expanded");
  });

  it("a click opens a worktree as a project tab; this project and a missing one do nothing", async () => {
    const { worktrees } = setup(list(MAIN, INNER, BESIDE_WT, GONE));
    await screen.findByRole("region", { name: /Worktrees/ });
    fireEvent.click(row(/^proj-e2e, /));
    expect(worktrees.openProject).toHaveBeenCalledWith("/home/u/proj-e2e");
    expect(row(/^proj-e2e, /)).toHaveAttribute(
      "title",
      expect.stringContaining("Open proj-e2e as a project tab"),
    );
    fireEvent.click(row(/^inner, /));
    expect(worktrees.openProject).toHaveBeenCalledWith("/home/u/proj/wt/inner");
    fireEvent.click(row(/^proj, /));
    fireEvent.click(row(/^old, /));
    expect(worktrees.openProject).toHaveBeenCalledTimes(2);
    expect(row(/^proj, /)).toHaveAttribute("aria-disabled", "true");
    expect(row(/^old, /)).toHaveAttribute("aria-disabled", "true");
    // No file tree in the list.
    expect(within(group()).queryByRole("tree")).toBeNull();
  });

  it("a worktree inside the project carries its branch in the tree and is shown there from the menu", async () => {
    setup(list(MAIN, INNER));
    await screen.findByRole("region", { name: /Worktrees/ });
    fireEvent.contextMenu(row(/^inner, /));
    fireEvent.click(
      within(screen.getByRole("menu", { name: "Worktree inner" })).getByRole("menuitem", {
        name: "Show in Files",
      }),
    );
    const folder = await screen.findByRole("treeitem", {
      name: "inner, Git worktree, branch feature/x, locked: busy",
    });
    // The reveal selects the folder once the tree has listed it (an update after the row appears).
    await waitFor(() => expect(folder).toHaveAttribute("aria-selected", "true"));
    expect(folder).toHaveTextContent("⎇ feature/x");
    // The project folder itself carries none (it is the tree).
    expect(screen.getByRole("treeitem", { name: "wt" })).toBeInTheDocument();
  });

  it("each worktree's menu opens it as a project tab, reveals it and copies its path", async () => {
    const { worktrees, ipc } = setup(list(MAIN, INNER, BESIDE_WT, GONE));
    await screen.findByRole("region", { name: /Worktrees/ });
    const menuOf = (name: RegExp) => {
      fireEvent.contextMenu(row(name));
      return screen.getByRole("menu", { name: /^Worktree / });
    };
    let menu = menuOf(/^proj-e2e, /);
    // Outside the project: nothing to show in Files.
    expect(within(menu).queryByRole("menuitem", { name: "Show in Files" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open as project tab" }));
    expect(worktrees.openProject).toHaveBeenCalledWith("/home/u/proj-e2e");
    menu = menuOf(/^proj-e2e, /);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Reveal in file manager" }));
    expect(worktrees.reveal).toHaveBeenCalledWith("p1", "/home/u/proj-e2e", "");
    menu = menuOf(/^inner, /);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Reveal in file manager" }));
    expect(ipc.revealInFileManager).toHaveBeenCalledWith("p1", "wt/inner");
    menu = menuOf(/^inner, /);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy path" }));
    expect(ipc.clipboardWrite).toHaveBeenCalledWith("clipboard", "/home/u/proj/wt/inner");
    // This project is open already; a gone worktree has no folder to open or show (its path can be copied).
    menu = menuOf(/^proj, /);
    expect(within(menu).getByRole("menuitem", { name: "Open as project tab" })).toBeDisabled();
    expect(within(menu).queryByRole("menuitem", { name: "Show in Files" })).toBeNull();
    fireEvent.keyDown(menu, { key: "Escape" });
    menu = menuOf(/^old, /);
    expect(within(menu).getByRole("menuitem", { name: "Open as project tab" })).toBeDisabled();
    expect(within(menu).getByRole("menuitem", { name: "Reveal in file manager" })).toBeDisabled();
    expect(within(menu).getByRole("menuitem", { name: "Copy path" })).toBeEnabled();
    fireEvent.keyDown(menu, { key: "Escape" });
    // The keyboard opens it too.
    fireEvent.keyDown(row(/^inner, /), { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "Worktree inner" })).toBeInTheDocument();
  });

  it("follows the repository: a worktree added or removed (git worktree add / remove)", async () => {
    const { change, worktrees } = setup(list(MAIN));
    await waitFor(() => expect(worktrees.list).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("region", { name: /Worktrees/ })).toBeNull();
    change(list(MAIN, BESIDE_WT));
    // Changes are collected briefly, then the list is read once.
    change(list(MAIN, BESIDE_WT));
    await waitFor(
      () => expect(screen.getByRole("region", { name: /Worktrees/ })).toBeInTheDocument(),
      {
        timeout: DELAY_MS + 1000,
      },
    );
    expect(worktrees.list).toHaveBeenCalledTimes(2);
    change(list(MAIN));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Worktrees/ })).toBeNull(), {
      timeout: DELAY_MS + 1000,
    });
  });
});
