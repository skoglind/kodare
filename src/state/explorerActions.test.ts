// T-M3-06 — Explorer operation rules (AC-M3-15, -35, -36, -37).
import { describe, expect, it } from "vitest";
import type { DirEntry } from "../ipc/types";
import { absolutePath, folderOf, menuActions, moveProblem, pasteProblem } from "./explorerActions";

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
    ]);
    expect(menuActions({ kind: "root" })).toEqual([
      "newFile",
      "newFolder",
      "paste",
      "copyPath",
      "copyRelativePath",
      "reveal",
      "openInTerminal",
    ]);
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
    const copy = { mode: "copy", path: "src", isDir: true } as const;
    expect(pasteProblem(copy, "")).toBeNull();
    expect(pasteProblem(copy, "src/lib")).toMatch(/into itself/);
    expect(pasteProblem({ ...copy, mode: "cut" }, "")).toMatch(/already in/);
  });
});

describe("paths (AC-M3-37)", () => {
  it("joins the root and the relative path", () => {
    expect(absolutePath("/home/u/proj", "src/a.ts")).toBe("/home/u/proj/src/a.ts");
    expect(absolutePath("/home/u/proj", "")).toBe("/home/u/proj");
    expect(absolutePath("/", "a")).toBe("/a");
  });
});
