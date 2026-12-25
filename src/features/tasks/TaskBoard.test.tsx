import { describe, expect, it } from "vitest";
import { taskEntry } from "../../test/taskFixtures";
import { dropAction } from "./TaskBoard";

describe("the board's rules", () => {
  it("dropAction: reorder within Todo, a status elsewhere, into Todo at the gap", () => {
    const todo = taskEntry({ status: "todo" });
    const doing = taskEntry({ status: "in_progress" });
    expect(dropAction(todo, 0, null)).toEqual({ kind: "none" });
    expect(dropAction(todo, 0, { status: "todo", gap: 3 })).toEqual({ kind: "reorder", index: 2 });
    expect(dropAction(todo, 1, { status: "todo", gap: 1 })).toEqual({ kind: "none" });
    expect(dropAction(todo, 0, { status: "in_review", gap: null })).toEqual({
      kind: "status",
      status: "in_review",
      index: null,
    });
    expect(dropAction(doing, -1, { status: "todo", gap: 0 })).toEqual({
      kind: "status",
      status: "todo",
      index: 0,
    });
    expect(dropAction(doing, -1, { status: "in_progress", gap: null })).toEqual({ kind: "none" });
  });
});
