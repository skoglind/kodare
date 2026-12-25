import { act, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, vi } from "vitest";
import {
  IpcError,
  type DirEntry,
  type DirListing,
  type Copied,
  type RootKind,
  ImportResult,
} from "../../ipc/types";
import type { ExplorerState } from "../../state/projects";
import type { ExplorerServices } from "./ExplorerHost";
import { ExplorerPanel } from "./ExplorerPanel";
import { ExplorerTree } from "./ExplorerTree";
import { NO_TRUST } from "../../test/gates";

export const entry = (
  path: string,
  kind: DirEntry["kind"],
  patch: Partial<DirEntry> = {},
): DirEntry => ({
  name: path.split("/").pop()!,
  path,
  kind,
  symlink: false,
  outsideRoot: false,
  broken: false,
  ...patch,
});

export function backend(dirs: Record<string, DirEntry[]>) {
  const fsListDir = vi.fn(async (_id: string, path: string): Promise<DirListing> => {
    const entries = dirs[path];
    if (!entries) throw new IpcError("NotFound", `${path} does not exist`);
    return { entries, limited: false };
  });
  // Like the backend: the entry and everything below it move; listings follow.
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
      leftOut: [],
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
    const copied: Copied = { path: join(toDir, name), leftOut: [] };
    return copied;
  });
  const fsDuplicate = vi.fn(async (_id: string, path: string) => fsCopy(_id, path, parent(path)));
  const revealInFileManager = vi.fn(async () => undefined);
  const terminalCd = vi.fn(async () => undefined);
  const clipboardWrite = vi.fn(async () => undefined);
  return {
    dirs,
    searchStart: vi.fn(async () => "s"),
    searchCancel: vi.fn(async () => undefined),
    fsListFiles: vi.fn(async () => ({ files: [], limited: false })),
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

export const TREE: Record<string, DirEntry[]> = {
  "": [
    entry("src", "dir"),
    entry("out", "other", { symlink: true, outsideRoot: true }),
    entry("link", "dir", { symlink: true }),
    entry("a.test.ts", "file"),
    entry("README.md", "file"),
  ],
  src: [entry("src/lib", "dir"), entry("src/main.rs", "file")],
  "src/lib": [entry("src/lib/x.rs", "file")],
  link: [entry("link/y.md", "file")],
};

/** File commands of which only the listing says anything. `dirs` may be of several roots. */
export function quietFiles(
  dirs: (path: string, root: RootKind) => DirEntry[] | undefined,
): ExplorerServices["ipc"] {
  const made = () => vi.fn(async () => "x");
  const copied = () => vi.fn(async () => ({ path: "x", leftOut: [] }));
  const done = () => vi.fn(async () => undefined);
  return {
    fsListDir: vi.fn(async (_id: string, path: string, root: RootKind = "project") => {
      const entries = dirs(path, root);
      if (!entries) throw new IpcError("NotFound", `${path} does not exist`);
      return { entries, limited: false };
    }),
    fsRename: made(),
    fsCreateFile: made(),
    fsCreateDir: made(),
    fsMove: made(),
    fsCopy: copied(),
    fsDuplicate: copied(),
    fsTrash: done(),
    fsImportDrop: vi.fn(async () => ({ copied: ["dropped.txt"], failed: [], leftOut: [] })),
    dropDiscard: done(),
    revealInFileManager: done(),
    terminalCd: done(),
    clipboardWrite: done(),
    searchStart: vi.fn(async () => "s"),
    searchCancel: done(),
    fsListFiles: vi.fn(async () => ({ files: [], limited: false })),
  };
}

/** The answer reads the state as it is now. */
export function showExplorer(
  services: ExplorerServices,
  initial: Partial<ExplorerState> = {},
  {
    view: View = ExplorerPanel,
    active = true,
  }: { view?: typeof ExplorerPanel | typeof ExplorerTree; active?: boolean } = {},
): () => ExplorerState {
  let current: ExplorerState = { expanded: [], ...initial };
  function Harness() {
    const [state, setState] = useState<ExplorerState>(current);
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
  return () => current;
}

export function setup(initial: Partial<ExplorerState> = {}, dirs = TREE, active = true) {
  const ipc = backend(structuredClone(dirs));
  const listeners = new Set<unknown>();
  const changeListeners = new Set<(dir: string) => void>();
  const services: ExplorerServices = {
    ipc,
    trust: NO_TRUST,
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
  };
  const state = showExplorer(services, initial, {
    view: ExplorerTree,
    active,
  });
  const changed = (dir: string) => act(() => changeListeners.forEach((l) => l(dir)));
  return {
    ipc,
    services,
    changed,
    listeners,
    state,
    tree: screen.getByRole("tree"),
  };
}

/** Checks its role too. */
export const row = (path: string) => {
  const el = document.querySelector<HTMLElement>(`[data-path="${path}"]`);
  if (!el) throw new Error(`no row for ${path}; rows: ${JSON.stringify(names())}`);
  expect(el).toHaveAttribute("role", "treeitem");
  return el;
};
export const names = () =>
  screen.queryAllByRole("treeitem").map((r) => r.getAttribute("data-path"));

export const menu = () => screen.getByRole("menu");
export const item = (name: string) => within(menu()).getByRole("menuitem", { name });
