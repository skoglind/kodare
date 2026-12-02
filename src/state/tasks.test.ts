// T-TASK-d — the tasks store: the one frontend data layer of the Tasks widget, tab, task document and window.
import { describe, expect, it } from "vitest";
import type { TaskEntry, TasksSummary } from "../ipc/types";
import { deferred } from "../test/fixtures";
import { fakeTasks, taskDetail, tasksOf, tasksSummary, tid } from "../test/taskFixtures";
import {
  createTasksStore,
  groupTasks,
  inProgressOf,
  movedEntries,
  taskKey,
  tasksAvailable,
  tasksSummaryOf,
  validTaskId,
  type TasksStore,
} from "./tasks";

const flush = () => new Promise((r) => setTimeout(r, 0));
const ids = (entries: readonly TaskEntry[]) => entries.map((e) => e.id);
const shown = (tasks: TasksStore) => ids(tasksSummaryOf(tasks.getState(), "p1")!.entries);

async function started(first: TasksSummary) {
  const f = fakeTasks(first);
  f.tasks.getState().track("p1");
  await f.tasks.getState().start();
  await flush();
  return f;
}

describe("movedEntries (as backlog::moved)", () => {
  // A, P, B, C with P in progress (the Rust test's order).
  const entries = tasksOf("todo", "in_progress", "todo", "todo", "done");
  const [A, P, B, C, D] = entries.map((e) => e.id);

  it("moves to the top, the bottom and an index among the todo tasks; done tasks stay last", () => {
    expect(ids(movedEntries(entries, C!, { to: "top" }))).toEqual([C, A, P, B, D]);
    expect(ids(movedEntries(entries, A!, { to: "bottom" }))).toEqual([P, B, C, A, D]);
    expect(ids(movedEntries(entries, C!, { to: "todo", index: 1 }))).toEqual([A, P, C, B, D]);
    expect(ids(movedEntries(entries, A!, { to: "todo", index: 9 }))).toEqual([P, B, C, A, D]);
    expect(ids(movedEntries(entries, B!, { to: "todo", index: 0 }))).toEqual([B, A, P, C, D]);
  });

  it("renumbers the ranks of the open tasks and leaves a done or unknown task where it is", () => {
    const moved = movedEntries(entries, C!, { to: "top" });
    expect(moved.map((e) => e.rank)).toEqual([0, 1, 2, 3, null]);
    expect(ids(movedEntries(entries, D!, { to: "top" }))).toEqual(ids(entries));
    expect(ids(movedEntries(entries, "TASK-000099", { to: "top" }))).toEqual(ids(entries));
  });
});

describe("selectors", () => {
  it("groups by status in the summary's order", () => {
    const g = groupTasks(tasksOf("todo", "in_progress", "blocked", "todo", "in_review", "done"));
    expect(ids(g.inProgress)).toEqual([tid(2)]);
    expect(ids(g.blocked)).toEqual([tid(3)]);
    expect(ids(g.inReview)).toEqual([tid(5)]);
    expect(ids(g.todo)).toEqual([tid(1), tid(4)]);
    expect(ids(g.done)).toEqual([tid(6)]);
  });

  it("valid ids", () => {
    expect(validTaskId("TASK-000012")).toBe(true);
    expect(validTaskId("TASK-000000")).toBe(false);
    expect(validTaskId("TASK-12")).toBe(false);
  });

  it("the widget and tab show once tasks/ exists, or to say why it cannot be read", async () => {
    const shownFor = async (summary: TasksSummary | Error) => {
      const f = fakeTasks(tasksSummary([]));
      if (summary instanceof Error) f.services.list.mockRejectedValue(summary);
      else f.services.list.mockResolvedValue(summary);
      expect(tasksAvailable(f.tasks.getState(), "p1")).toBe(false); // nothing known
      f.tasks.getState().track("p1");
      expect(tasksAvailable(f.tasks.getState(), "p1")).toBe(false); // loading
      await flush();
      return tasksAvailable(f.tasks.getState(), "p1");
    };
    const unavailable = (reason: "noFolder" | "aiWorkspace" | "unreadable") =>
      tasksSummary([], { unavailable: { reason, detail: null } });
    expect(await shownFor(tasksSummary([]))).toBe(true);
    expect(await shownFor(unavailable("noFolder"))).toBe(false);
    expect(await shownFor(unavailable("aiWorkspace"))).toBe(false);
    expect(await shownFor(unavailable("unreadable"))).toBe(true);
    expect(await shownFor(new Error("boom"))).toBe(true);
  });
});

describe("tasks store", () => {
  it("lists a tracked project, follows pushed summaries and ignores older ones", async () => {
    const first = tasksSummary(tasksOf("todo", "in_progress"), { revision: 3 });
    const f = await started(first);
    expect(f.services.list).toHaveBeenCalledWith("p1");
    expect(inProgressOf(f.tasks.getState(), "p1")).toBe(1);
    f.push(tasksSummary(tasksOf("in_progress", "in_progress")));
    expect(inProgressOf(f.tasks.getState(), "p1")).toBe(2);
    // A list answer older than the pushed summary does not take it back.
    f.services.list.mockResolvedValueOnce(first);
    f.tasks.getState().refresh("p1");
    await flush();
    expect(f.services.list).toHaveBeenLastCalledWith("p1", true);
    expect(inProgressOf(f.tasks.getState(), "p1")).toBe(2);
    expect(f.tasks.getState().byProject.p1).toMatchObject({ refreshing: false });
  });

  it("is the widget source: pushed data, trigger lists the folder again", async () => {
    const f = await started(tasksSummary(tasksOf("todo")));
    const source = f.tasks.getState().sourceOf("p1");
    expect(source.store.getState().data?.entries).toHaveLength(1);
    f.push(tasksSummary(tasksOf("todo", "todo")));
    expect(source.store.getState().data?.entries).toHaveLength(2);
    source.trigger();
    await flush();
    expect(f.services.list).toHaveBeenLastCalledWith("p1", true);
  });

  it("shows a reorder at once, keeps it over a pushed summary until answered, and takes the answer", async () => {
    const entries = tasksOf("todo", "todo", "todo");
    const f = await started(tasksSummary(entries, { revision: 5 }));
    const answer = deferred<TasksSummary>();
    f.services.reorder.mockReturnValueOnce(answer.promise);
    const done = f.tasks.getState().reorder("p1", tid(3), { to: "top" });
    expect(shown(f.tasks)).toEqual([tid(3), tid(1), tid(2)]);
    // A summary pushed meanwhile (written before the move) does not take it back.
    f.push(tasksSummary(entries));
    expect(shown(f.tasks)).toEqual([tid(3), tid(1), tid(2)]);
    answer.resolve(tasksSummary(movedEntries(entries, tid(3), { to: "top" }), { revision: 99 }));
    await done;
    expect(shown(f.tasks)).toEqual([tid(3), tid(1), tid(2)]);
    expect(f.services.reorder).toHaveBeenCalledWith("p1", tid(3), { to: "top" });
  });

  it("runs reorders one at a time; the answer of the first does not undo the second", async () => {
    const entries = tasksOf("todo", "todo", "todo");
    const f = await started(tasksSummary(entries, { revision: 5 }));
    const first = deferred<TasksSummary>();
    const second = deferred<TasksSummary>();
    f.services.reorder.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const a = f.tasks.getState().reorder("p1", tid(1), { to: "todo", index: 1 });
    const b = f.tasks.getState().reorder("p1", tid(1), { to: "todo", index: 2 });
    expect(shown(f.tasks)).toEqual([tid(2), tid(3), tid(1)]);
    await flush();
    expect(f.services.reorder).toHaveBeenCalledTimes(1);
    const afterFirst = movedEntries(entries, tid(1), { to: "todo", index: 1 });
    first.resolve(tasksSummary(afterFirst, { revision: 6 }));
    await a;
    await flush();
    expect(shown(f.tasks)).toEqual([tid(2), tid(3), tid(1)]);
    expect(f.services.reorder).toHaveBeenCalledTimes(2);
    second.resolve(
      tasksSummary(movedEntries(afterFirst, tid(1), { to: "todo", index: 2 }), { revision: 7 }),
    );
    await b;
    expect(shown(f.tasks)).toEqual([tid(2), tid(3), tid(1)]);
  });

  it("a refused reorder goes back, lists again and rejects with the reason", async () => {
    const entries = tasksOf("todo", "todo");
    const f = await started(tasksSummary(entries, { revision: 5 }));
    f.services.reorder.mockRejectedValueOnce({ kind: "Unavailable", message: "locked" });
    const calls = f.services.list.mock.calls.length;
    await expect(f.tasks.getState().reorder("p1", tid(2), { to: "top" })).rejects.toThrow("locked");
    expect(shown(f.tasks)).toEqual([tid(1), tid(2)]);
    expect(f.services.list.mock.calls.length).toBe(calls + 1);
  });

  it("a status change goes to the backend; its answer reaches a shown task's detail", async () => {
    const entries = tasksOf("todo");
    const f = await started(tasksSummary(entries));
    const stop = f.tasks.getState().watchDetail("p1", tid(1));
    await flush();
    expect(f.tasks.getState().details[taskKey("p1", tid(1))]).toMatchObject({ kind: "loaded" });
    f.services.setStatus.mockResolvedValueOnce(
      taskDetail({ ...entries[0]!, status: "blocked" }, { revision: 2, blockedReason: "why" }),
    );
    const detail = await f.tasks.getState().setStatus("p1", tid(1), "blocked", "why");
    expect(f.services.setStatus).toHaveBeenCalledWith("p1", tid(1), "blocked", "why");
    expect(detail.status).toBe("blocked");
    expect(f.tasks.getState().details[taskKey("p1", tid(1))]).toMatchObject({
      kind: "loaded",
      detail: { status: "blocked" },
    });
    stop();
    expect(f.tasks.getState().details[taskKey("p1", tid(1))]).toBeUndefined();
    f.services.setStatus.mockRejectedValueOnce({ kind: "Invalid", message: "needs a reason" });
    await expect(f.tasks.getState().setStatus("p1", tid(1), "blocked")).rejects.toThrow(
      "needs a reason",
    );
    expect(f.services.setStatus).toHaveBeenLastCalledWith("p1", tid(1), "blocked");
  });

  it("a shown task loads again when listed with another SHA-256, and is missing when no longer listed", async () => {
    const entries = tasksOf("todo", "todo");
    const f = await started(tasksSummary(entries));
    f.tasks.getState().watchDetail("p1", tid(2));
    await flush();
    expect(f.services.show).toHaveBeenCalledTimes(1);
    f.push(tasksSummary(entries)); // same versions: nothing to load
    await flush();
    expect(f.services.show).toHaveBeenCalledTimes(1);
    f.push(tasksSummary([entries[0]!, { ...entries[1]!, sha256: "changed" }]));
    await flush();
    expect(f.services.show).toHaveBeenCalledTimes(2);
    f.push(tasksSummary([entries[0]!]));
    await flush();
    expect(f.tasks.getState().details[taskKey("p1", tid(2))]).toEqual({ kind: "missing" });
    // Known to be gone: a later summary does not ask again.
    f.push(tasksSummary([entries[0]!]));
    await flush();
    expect(f.services.show).toHaveBeenCalledTimes(3);
  });

  it("a shown task that leaves the list for the archive shows as archived (TASK-000050)", async () => {
    const entries = tasksOf("todo", "done");
    const f = await started(tasksSummary(entries));
    f.tasks.getState().watchDetail("p1", tid(2));
    await flush();
    f.archive(entries[1]!);
    f.push(tasksSummary([entries[0]!], { counts: { ...tasksSummary([]).counts, archived: 1 } }));
    await flush();
    const d = f.tasks.getState().details[taskKey("p1", tid(2))];
    expect(d?.kind === "loaded" && d.detail.archived).toBe(true);
    // Archived: a later summary does not load it again.
    const calls = f.services.show.mock.calls.length;
    f.push(tasksSummary([entries[0]!]));
    await flush();
    expect(f.services.show).toHaveBeenCalledTimes(calls);
    expect(await f.tasks.getState().archived("p1")).toEqual([entries[1]]);
  });

  it("archive and delete go to the backend and take its summary; a page without them refuses", async () => {
    const f = await started(tasksSummary(tasksOf("done", "todo")));
    await f.tasks.getState().archive("p1", tid(1));
    expect(f.services.archive).toHaveBeenCalledWith("p1", tid(1));
    await f.tasks.getState().delete("p1", tid(2), "sha-2");
    expect(f.services.delete).toHaveBeenCalledWith("p1", tid(2), "sha-2");
    await f.tasks.getState().delete("p1", tid(2));
    expect(f.services.delete).toHaveBeenLastCalledWith("p1", tid(2));
    expect(tasksSummaryOf(f.tasks.getState(), "p1")!.revision).toBe(f.revision());
    f.services.delete.mockRejectedValueOnce({ kind: "Changed", message: "changed since" });
    await expect(f.tasks.getState().delete("p1", tid(2), "old")).rejects.toThrow("changed since");

    const { archive: _a, delete: _d, archived: _l, ...rest } = f.services;
    const bare = createTasksStore(rest);
    await expect(bare.getState().archive("p1", tid(1))).rejects.toThrow("cannot archive");
    await expect(bare.getState().delete("p1", tid(1))).rejects.toThrow("cannot archive");
    await expect(bare.getState().archived("p1")).rejects.toThrow("cannot archive");
  });

  it("quick-add creates through the backend; without a live channel the project is listed again", async () => {
    const f = fakeTasks(tasksSummary([]));
    f.services.listen.mockRejectedValueOnce(new Error("no channel"));
    f.tasks.getState().track("p1");
    await f.tasks.getState().start();
    await flush();
    expect(f.tasks.getState().live).toEqual({ kind: "failed", message: "no channel" });
    const calls = f.services.list.mock.calls.length;
    await f.tasks.getState().create("p1", "Write the docs");
    expect(f.services.create).toHaveBeenCalledWith("p1", "Write the docs");
    expect(f.services.list.mock.calls.length).toBe(calls + 1);
    await f.tasks.getState().create("p1", "Urgent", true);
    expect(f.services.create).toHaveBeenLastCalledWith("p1", "Urgent", true);
  });

  it("forget drops the project and ignores late answers", async () => {
    const f = await started(tasksSummary(tasksOf("in_progress")));
    const late = deferred<TasksSummary>();
    f.services.list.mockReturnValueOnce(late.promise);
    f.tasks.getState().refresh("p1");
    f.tasks.getState().forget("p1");
    late.resolve(tasksSummary(tasksOf("in_progress", "in_progress"), { revision: 9 }));
    await flush();
    f.push(tasksSummary(tasksOf("in_progress")));
    expect(f.tasks.getState().byProject.p1).toBeUndefined();
    expect(inProgressOf(f.tasks.getState(), "p1")).toBe(0);
  });
});
