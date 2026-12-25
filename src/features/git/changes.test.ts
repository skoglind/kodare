import { describe, expect, it } from "vitest";
import type { ChangedPath, RepoStatus } from "../../ipc/types";
import { groupChanges } from "./changes";

const BASE: RepoStatus = {
  branch: "main",
  head: "abc1234",
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  fetchedAt: null,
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
  });
});
