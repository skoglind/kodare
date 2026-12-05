// TASK-000102: the search scope — kept per project for the session, the picker's folders and filter.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  filterFolders,
  foldersOf,
  inScope,
  resetSearchScopes,
  scopeAfterMove,
  scopeLabel,
  searchScope,
  setSearchScope,
  subscribeSearchScopes,
} from "./searchScope";

afterEach(resetSearchScopes);

describe("search scope", () => {
  it("is the root by default and kept per project; listeners hear real changes only", () => {
    const heard = vi.fn();
    const off = subscribeSearchScopes(heard);
    expect(searchScope("p1")).toBe("");
    setSearchScope("p1", "src/ui");
    expect(searchScope("p1")).toBe("src/ui");
    expect(searchScope("p2")).toBe("");
    setSearchScope("p1", "src/ui");
    expect(heard).toHaveBeenCalledTimes(1);
    setSearchScope("p1", "");
    expect(searchScope("p1")).toBe("");
    off();
    setSearchScope("p1", "docs");
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("holds a path at or below its folder, not a sibling with the same start", () => {
    expect(inScope("src/a.rs", "")).toBe(true);
    expect(inScope("src/a.rs", "src")).toBe(true);
    expect(inScope("src", "src")).toBe(true);
    expect(inScope("srcx/a.rs", "src")).toBe(false);
    expect(inScope("a.rs", "src")).toBe(false);
  });

  it("follows a rename or move of its folder or an ancestor", () => {
    expect(scopeAfterMove("src/ui", "src", "lib")).toBe("lib/ui");
    expect(scopeAfterMove("src/ui", "src/ui", "ui")).toBe("ui");
    expect(scopeAfterMove("src/ui", "src/u", "x")).toBe("src/ui");
    expect(scopeAfterMove("", "src", "lib")).toBe("");
  });

  it("is shown as the folder's path, or the whole project", () => {
    expect(scopeLabel("")).toBe("Whole project");
    expect(scopeLabel("src/ui")).toBe("src/ui");
    // A name that is not UTF-8 arrives as NUL + hex and is shown decoded.
    expect(scopeLabel("a/\0ff")).toBe("a/�");
  });

  it("lists every folder holding a file, ancestors included, in path order", () => {
    const folders = foldersOf(["README.md", "src/ui/a.ts", "src/ui/b.ts", "Docs/x.md", "src/z.rs"]);
    expect(folders.map((f) => f.path)).toEqual(["Docs", "src", "src/ui"]);
    expect(folders[2]).toMatchObject({ name: "ui", dir: "src", key: "src/ui" });
    expect(folders[0]).toMatchObject({ name: "Docs", dir: "", key: "docs" });
  });

  it("filters by every typed word, case-insensitive, capped", () => {
    const folders = foldersOf(["src/ui/explorer/a.ts", "src/state/b.ts", "e2e/specs/c.ts"]);
    expect(filterFolders(folders, "").folders).toHaveLength(folders.length);
    expect(filterFolders(folders, "UI EXP").folders.map((f) => f.path)).toEqual([
      "src/ui/explorer",
    ]);
    expect(filterFolders(folders, "nothing").folders).toEqual([]);
    expect(filterFolders(folders, "s", 2)).toMatchObject({ more: true });
    expect(filterFolders(folders, "s", 2).folders).toHaveLength(2);
  });
});
