// T-INV-35 (WA-09, WA-10, WA-12; D-196) — the Git widget's grouping, path split and upstream words.
import { describe, expect, it } from "vitest";
import type { ChangedPath, RepoStatus } from "../../ipc/types";
import { groupChanges, splitPath, upstreamState, upstreamText } from "./changes";

const BASE: RepoStatus = {
  branch: "main",
  head: "abc1234",
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  staged: 0,
  unstaged: 0,
  untracked: 0,
  conflicted: 0,
  paths: [],
  more: 0,
  lastCommit: null,
  operation: null,
  unpushed: [],
  stashes: [],
  moreStashes: false,
  slow: false,
  untrackedSkipped: false,
};

const p = (
  display: string,
  state: ChangedPath["state"],
  code: string,
  from: string | null = null,
): ChangedPath => ({ display, path: display, state, code, from });

describe("groupChanges", () => {
  it("puts each path in its groups with the group's letter; empty groups are left out", () => {
    const groups = groupChanges({
      ...BASE,
      paths: [
        p("a.ts", "staged", "A."),
        p("b.ts", "both", "MD"),
        p("c.ts", "unstaged", ".T"),
        p("d.ts", "untracked", "??"),
        p("e.ts", "staged", "R.", "old/e.ts"),
      ],
      staged: 3,
      unstaged: 2,
      untracked: 1,
    });
    expect(groups.map((g) => [g.id, g.count])).toEqual([
      ["staged", 3],
      ["changes", 2],
      ["untracked", 1],
    ]);
    const rows = (id: string) =>
      groups
        .find((g) => g.id === id)!
        .rows.map((r) => `${r.letter} ${r.entry.display} ${r.meaning}`);
    expect(rows("staged")).toEqual([
      "A a.ts added",
      "M b.ts modified",
      "R e.ts renamed from old/e.ts",
    ]);
    expect(rows("changes")).toEqual(["D b.ts deleted", "T c.ts type changed"]);
    expect(rows("untracked")).toEqual(["? d.ts untracked"]);
    // A path in two groups has two keys.
    const keys = groups.flatMap((g) => g.rows.map((r) => r.key));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("conflicts first, in words; a count beyond the listed rows is kept", () => {
    const groups = groupChanges({
      ...BASE,
      paths: [p("x", "conflicted", "DU"), p("y", "conflicted", "XY")],
      conflicted: 2,
      untracked: 40,
      more: 40,
    });
    expect(groups[0]!.rows.map((r) => r.meaning)).toEqual([
      "conflicted: deleted by us",
      "conflicted",
    ]);
    expect(groups[1]).toMatchObject({ id: "untracked", count: 40, rows: [] });
  });
});

describe("splitPath", () => {
  it("the file name and its folder; a folder keeps its slash", () => {
    expect(splitPath("src/ui/a.tsx")).toEqual({ name: "a.tsx", dir: "src/ui" });
    expect(splitPath("README.md")).toEqual({ name: "README.md", dir: "" });
    expect(splitPath("build/out/")).toEqual({ name: "out/", dir: "build" });
    expect(splitPath("new/")).toEqual({ name: "new/", dir: "" });
  });
});

describe("upstreamState", () => {
  it("says the state in words, zeros hidden", () => {
    const text = (r: Partial<RepoStatus>) => {
      const s = upstreamState({ ...BASE, ...r });
      return s && `${upstreamText(s)} (${s.tone})`;
    };
    expect(text({})).toBe("in sync with origin/main (quiet)");
    expect(text({ ahead: 2, behind: 1 })).toBe("2 to push · 1 to pull (pending)");
    expect(text({ ahead: 0, behind: 4 })).toBe("4 to pull (pending)");
    expect(text({ upstream: null, ahead: null, behind: null })).toBe(
      "not pushed (no upstream) (pending)",
    );
    expect(text({ ahead: null, behind: null })).toBe("origin/main is gone (warning)");
    expect(text({ branch: null, upstream: null })).toBeNull();
    expect(upstreamState({ ...BASE, ahead: 2, behind: 1 })!.parts.map((x) => x.arrow)).toEqual([
      "↑",
      "↓",
    ]);
  });
});
