// T-M3-06 — Explorer operation rules (AC-M3-15, -35, -36, -37).
import { describe, expect, it } from "vitest";
import type { DirEntry } from "../ipc/types";
import {
  absolutePath,
  folderOf,
  itemsName,
  listed,
  MENU_HINTS,
  menuActions,
  menuLabel,
  moveProblem,
  movesProblem,
  pasteProblem,
} from "./explorerActions";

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

describe("menu (AC-M3-15)", () => {
  it("offers the REQ-EXP-18 entries for an entry, fewer for the root (AC-M3-15)", () => {
    const file = { kind: "entry", entry: entry("src/a.ts", "file") } as const;
    expect(menuActions(file)).toEqual([
      "newFile",
      "newFolder",
      "rename",
      "duplicate",
      "trash",
      "cut",
      "copy",
      "paste",
      "copyPath",
      "copyRelativePath",
      "reveal",
      "openInTerminal",
      "showHistory",
    ]);
    expect(menuActions({ kind: "root" })).toEqual([
      "newFile",
      "newFolder",
      "paste",
      "copyPath",
      "copyRelativePath",
      "reveal",
      "openInTerminal",
      "showHistory",
    ]);
  });

  it("a real folder can be searched on its own; a file, a link or the root cannot (TASK-000102)", () => {
    const of = (e: DirEntry) => menuActions({ kind: "entry", entry: e });
    expect(of(entry("src", "dir")).at(-1)).toBe("searchInFolder");
    expect(of(entry("src/a.ts", "file"))).not.toContain("searchInFolder");
    expect(of(entry("link", "dir", { symlink: true }))).not.toContain("searchInFolder");
    expect(of(entry("out", "dir", { symlink: true, outsideRoot: true }))).not.toContain(
      "searchInFolder",
    );
    expect(menuActions({ kind: "root" })).not.toContain("searchInFolder");
    expect(menuLabel("searchInFolder", { kind: "root" })).toBe("Search in folder…");
  });

  it("New and Paste go into a folder itself, a file's folder, or the root", () => {
    expect(folderOf({ kind: "entry", entry: entry("src", "dir") })).toBe("src");
    expect(folderOf({ kind: "entry", entry: entry("src/a.ts", "file") })).toBe("src");
    expect(folderOf({ kind: "entry", entry: entry("out", "dir", { outsideRoot: true }) })).toBe("");
    expect(folderOf({ kind: "root" })).toBe("");
  });
});

describe("move and paste rules (AC-M3-35, -36)", () => {
  it("refuses a move into itself, its subtree or the folder it is in", () => {
    expect(moveProblem({ path: "src", isDir: true }, "src")).toMatch(/into itself/);
    expect(moveProblem({ path: "src", isDir: true }, "src/lib")).toMatch(/own subfolder/);
    expect(moveProblem({ path: "src/a.ts", isDir: false }, "src")).toMatch(/already in/);
    expect(moveProblem({ path: "src/a.ts", isDir: false }, "")).toBeNull();
    expect(moveProblem({ path: "src", isDir: true }, "srcx")).toBeNull();
  });

  it("a copy may be pasted into its own folder (duplicate name), not into its own subtree", () => {
    const copy = { mode: "copy", items: [{ path: "src", isDir: true }] } as const;
    expect(pasteProblem(copy, "")).toBeNull();
    expect(pasteProblem(copy, "src/lib")).toMatch(/into itself/);
    expect(pasteProblem({ ...copy, mode: "cut" }, "")).toMatch(/already in/);
  });

  it("several entries are refused together when one of them cannot go there (T-INV-60)", () => {
    const items = [
      { path: "a.md", isDir: false },
      { path: "src", isDir: true },
    ];
    expect(pasteProblem({ mode: "copy", items }, "lib")).toBeNull();
    expect(pasteProblem({ mode: "copy", items }, "src/lib")).toMatch(/into itself/);
    expect(pasteProblem({ mode: "cut", items }, "")).toMatch(/already in/);
    expect(pasteProblem({ mode: "cut", items: [] }, "")).toMatch(/Nothing/);
    expect(movesProblem(items, "lib")).toBeNull();
    expect(movesProblem(items, "src")).toMatch(/into itself/);
  });
});

describe("several entries (T-INV-60)", () => {
  const entries = [entry("a.md", "file"), entry("src", "dir"), entry("b.md", "file")];
  const many = { kind: "entries", entries } as const;

  it("the menu keeps what works on many: trash, cut, copy and the paths", () => {
    expect(menuActions(many)).toEqual(["trash", "cut", "copy", "copyPath", "copyRelativePath"]);
    expect(menuLabel("trash", many)).toBe("Move 3 items to trash");
    expect(menuLabel("copyPath", many)).toBe("Copy paths");
    expect(menuLabel("copyRelativePath", many)).toBe("Copy relative paths");
    expect(menuLabel("trash", { kind: "entry", entry: entries[0]! })).toBe("Move to trash");
  });

  it("menu entries show the keys the tree answers to (UX-14)", () => {
    expect(MENU_HINTS).toEqual({
      rename: "F2",
      trash: "Delete",
      cut: "Ctrl+X",
      copy: "Ctrl+C",
      paste: "Ctrl+V",
    });
  });

  it("names one entry, counts several, and lists a few with how many more", () => {
    expect(itemsName(["a.md"])).toBe("a.md");
    expect(itemsName(["a.md", "b.md"])).toBe("2 items");
    expect(listed(["a", "b"])).toBe("a, b");
    expect(listed(["a", "b", "c", "d", "e"])).toBe("a, b, c and 2 more");
    expect(listed(["a", "b", "c", "d", "e"], 5)).toBe("a, b, c, d, e");
  });
});

describe("paths (AC-M3-37)", () => {
  it("joins the root and the relative path", () => {
    expect(absolutePath("/home/u/proj", "src/a.ts")).toBe("/home/u/proj/src/a.ts");
    expect(absolutePath("/home/u/proj", "")).toBe("/home/u/proj");
    expect(absolutePath("/", "a")).toBe("/a");
  });
});
