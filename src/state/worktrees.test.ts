// T-UX-02 / TASK-000088 — the worktree list's model: what is checked out, the markers (this project, main worktree,
// locked, missing), where a worktree is from the project folder, the order, the badges on worktree folders inside
// the project, and when the list is shown; folder badges merged (T-LATER-03 reuse).
import { describe, expect, it } from "vitest";
import type { Worktree, WorktreeList } from "../ipc/types";
import { badgeText, mergeBadges, NO_BADGES, type BadgeMap } from "./folderBadges";
import {
  checkout,
  hasGroup,
  insideBadges,
  locationFrom,
  openable,
  orderedWorktrees,
  repositoryName,
  rowLabel,
  sameList,
  worktreeBadges,
  worktreeMarkers,
  worktreeName,
} from "./worktrees";

const wt = (patch: Partial<Worktree> = {}): Worktree => ({
  path: "/home/u/proj",
  branch: "main",
  head: "1a2b3c4d5e6f",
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
const list = (...worktrees: Worktree[]): WorktreeList => ({
  kind: "worktrees",
  worktrees,
  limited: false,
});
const labels = (badges: { tone: string; label: string }[]) =>
  badges.map((b) => `${b.tone}:${b.label}`);

describe("a worktree's row", () => {
  it("says what is checked out: the branch, detached at a commit, bare", () => {
    expect(checkout(wt())).toEqual({ text: "⎇ main", description: "branch main", branch: true });
    expect(checkout(wt({ branch: null, detached: true }))).toEqual({
      text: "detached at 1a2b3c4",
      description: "detached at 1a2b3c4",
      branch: false,
    });
    expect(checkout(wt({ branch: null, head: null, detached: true })).description).toBe(
      "detached HEAD",
    );
    expect(checkout(wt({ bare: true, branch: null, head: null })).text).toBe("bare");
  });

  it("marks only what stands out: this project, the main worktree, locked, missing", () => {
    expect(labels(worktreeMarkers(wt()))).toEqual(["accent:this project", "plain:main worktree"]);
    // A linked worktree says nothing more ("linked" is every other one).
    expect(worktreeMarkers(wt({ main: false, current: false }))).toEqual([]);
    const odd = wt({
      main: false,
      current: false,
      locked: "",
      prunable: "gitdir file points nowhere",
      browsable: false,
    });
    expect(labels(worktreeMarkers(odd))).toEqual(["caution:locked", "caution:missing"]);
    expect(badgeText(worktreeMarkers(odd))).toBe(
      "locked, its folder is missing: gitdir file points nowhere",
    );
    expect(badgeText(worktreeMarkers(wt({ current: false, locked: "review" })))).toBe(
      "main worktree, locked: review",
    );
    // A folder that is not the worktree any more (not prunable) is missing too; a bare one is not.
    expect(labels(worktreeMarkers(wt({ main: false, current: false, browsable: false })))).toEqual([
      "caution:missing",
    ]);
    expect(
      worktreeMarkers(wt({ main: false, current: false, bare: true, browsable: false })),
    ).toEqual([]);
  });

  it("says where it is from the project folder", () => {
    const root = "/home/u/proj";
    expect(locationFrom(root, "/home/u/proj")).toBe("");
    expect(locationFrom(root, "/home/u/proj/.claude/worktrees/a")).toBe(".claude/worktrees/a");
    expect(locationFrom(root, "/home/u/proj-e2e")).toBe("../proj-e2e");
    expect(locationFrom(root, "/home/u/proj/")).toBe("");
    // The project inside a worktree (a linked one in the main one's folder): up to it — three levels is far.
    expect(locationFrom("/home/u/proj/wt", "/home/u/proj")).toBe("..");
    expect(locationFrom("/home/u/proj/.claude/worktrees/a", "/home/u/proj")).toBe("/home/u/proj");
    expect(locationFrom(root, "/home/other/x")).toBe("../../other/x");
    // Far away (more than two levels up) or without a project folder: the absolute path.
    expect(locationFrom(root, "/mnt/x/y")).toBe("/mnt/x/y");
    expect(locationFrom("/home/u/a/b/c", "/home/u/x")).toBe("/home/u/x");
    expect(locationFrom(undefined, "/home/u/x")).toBe("/home/u/x");
  });

  it("is labelled with all of it, and opens unless it is this project or missing", () => {
    const beside = wt({ path: "/home/u/proj-e2e", main: false, current: false, inside: null });
    expect(rowLabel(beside, "/home/u/proj")).toBe("proj-e2e, branch main, at ../proj-e2e");
    expect(rowLabel(wt(), "/home/u/proj")).toBe("proj, branch main, this project, main worktree");
    expect(openable(beside)).toBe(true);
    expect(openable(wt())).toBe(false);
    expect(openable({ ...beside, browsable: false })).toBe(false);
  });
});

describe("the list and the folder badges", () => {
  const main = wt();
  const inner = wt({
    path: "/home/u/proj/.claude/worktrees/a",
    inside: ".claude/worktrees/a",
    main: false,
    current: false,
    branch: "a",
  });
  const beside = wt({ path: "/home/u/proj-e2e", inside: null, main: false, current: false });

  it("is shown once there is a linked worktree", () => {
    expect(hasGroup(null)).toBe(false);
    expect(hasGroup({ kind: "notRepository" })).toBe(false);
    expect(hasGroup(list(main))).toBe(false);
    expect(hasGroup(list(main, beside))).toBe(true);
    expect(repositoryName(list(main, beside))).toBe("proj");
    expect(worktreeName(beside)).toBe("proj-e2e");
    expect(worktreeName(wt({ path: "/" }))).toBe("/");
  });

  it("puts this project first, then the main worktree, then Git's order", () => {
    const notMain = { ...main, current: false };
    const project = { ...inner, current: true };
    const other = { ...beside, path: "/home/u/other" };
    expect(orderedWorktrees(list(notMain, beside, project, other)).map(worktreeName)).toEqual([
      "a",
      "proj",
      "proj-e2e",
      "other",
    ]);
    expect(orderedWorktrees(null)).toEqual([]);
  });

  it("puts one branch badge (saying it is a worktree) on worktree folders inside the project", () => {
    const map = insideBadges(list(main, inner, beside));
    expect([...map.keys()]).toEqual([".claude/worktrees/a"]);
    expect(labels([...map.get(".claude/worktrees/a")!])).toEqual(["accent:⎇ a"]);
    expect(badgeText(map.get(".claude/worktrees/a")!)).toBe("Git worktree, branch a");
    expect(labels(worktreeBadges({ ...inner, branch: null, locked: "x" }))).toEqual([
      "plain:detached at 1a2b3c4",
      "caution:locked",
    ]);
    // A folder that does not claim to be the worktree (browsable false) gets none.
    expect(insideBadges(list(main, { ...inner, browsable: false })).size).toBe(0);
  });

  it("an unchanged answer is the same list", () => {
    expect(sameList(list(main, beside), list(wt(), { ...beside }))).toBe(true);
    expect(sameList(list(main, beside), list(main, { ...beside, locked: "" }))).toBe(false);
  });
});

describe("folder badges", () => {
  const a: BadgeMap = new Map([["x", [{ label: "AI workspace", tone: "plain" as const }]]]);
  const b: BadgeMap = new Map([
    ["x", [{ label: "main", tone: "accent" as const, description: "branch main" }]],
    ["y", [{ label: "linked", tone: "plain" as const }]],
  ]);

  it("merge per path in order, and keep a lone map as it is", () => {
    expect(mergeBadges(a, NO_BADGES, null)).toBe(a);
    expect(mergeBadges()).toBe(NO_BADGES);
    const m = mergeBadges(a, b);
    expect(badgeText(m.get("x")!)).toBe("AI workspace, branch main");
    expect(m.get("y")!.map((x) => x.label)).toEqual(["linked"]);
  });
});
