// T-TASK-e — the task document's unsaved edits: only touched fields are held, a value back to the task's own drops
// the change, and a save sends what differs from the task now.
import { describe, expect, it } from "vitest";
import { IpcError, type TaskDetail } from "../../../ipc/types";
import { fakeTasks, taskDetail, taskEntry, tasksSummary } from "../../../test/taskFixtures";
import {
  changedFields,
  createTaskEdits,
  hasTaskEdits,
  parseList,
  saveTaskEdit,
  shownForm,
  taskIdsWithEdits,
} from "./taskEdits";

const detail = taskDetail(taskEntry({ labels: ["bug"], refs: ["T-1"] }), {
  description: "Old text",
});

describe("task edits", () => {
  it("parseList trims and drops empty items", () => {
    expect(parseList(" bug, ui ,, ")).toEqual(["bug", "ui"]);
    expect(parseList("")).toEqual([]);
  });

  it("holds only touched fields; a value equal to the task's drops the change", () => {
    const edits = createTaskEdits();
    edits.getState().change("p1", detail, { title: "New title" });
    expect(hasTaskEdits(edits.getState(), "p1", detail.id)).toBe(true);
    expect(edits.getState().edits[`p1\n${detail.id}`]).toEqual({
      base: detail.sha256,
      fields: { title: "New title" },
    });
    edits.getState().change("p1", detail, { title: "  A task " });
    expect(hasTaskEdits(edits.getState(), "p1", detail.id)).toBe(false);
    edits.getState().change("p1", detail, { labels: "bug ," });
    expect(hasTaskEdits(edits.getState(), "p1", detail.id)).toBe(false);
  });

  it("a save sends what differs from the task now; untouched fields show the task as it is", () => {
    const edits = createTaskEdits();
    edits.getState().change("p1", detail, { labels: "bug, ui", assignee: "user" });
    const edit = edits.getState().edits[`p1\n${detail.id}`];
    // Claude changed the description meanwhile: shown, and not sent.
    const now = { ...detail, sha256: "sha-2", description: "Claude's text" };
    expect(shownForm(edit, now)).toMatchObject({
      labels: "bug, ui",
      assignee: "user",
      description: "Claude's text",
    });
    expect(changedFields(edit, now)).toEqual({ labels: ["bug", "ui"], assignee: "user" });
    // The blocked reason only while blocked.
    edits.getState().change("p1", detail, { blockedReason: "x" });
    expect(changedFields(edits.getState().edits[`p1\n${detail.id}`], now)).not.toHaveProperty(
      "blockedReason",
    );
    expect(
      changedFields(edits.getState().edits[`p1\n${detail.id}`], {
        ...now,
        status: "blocked",
        blockedReason: "y",
      }),
    ).toMatchObject({ blockedReason: "x" });
    edits.getState().discard("p1", detail.id);
    expect(edits.getState().edits).toEqual({});
  });
});

// T-TASK-g — the close questions save a task's edits from outside its view.
describe("saving task edits from the close questions", () => {
  const entry = taskEntry({ labels: ["bug"] });
  const setup = () => {
    const fake = fakeTasks(tasksSummary([entry]));
    const edits = createTaskEdits();
    edits.getState().change("p1", taskDetail(entry), { title: "Renamed" });
    return { ...fake, edits };
  };

  it("loads the task, sends the touched fields against the version loaded, drops the edit and stops watching", async () => {
    const { tasks, services, edits } = setup();
    services.update.mockImplementation(async () =>
      taskDetail({ ...entry, title: "Renamed", sha256: "sha-2" }),
    );
    expect(taskIdsWithEdits(edits.getState(), "p1")).toEqual([entry.id]);
    await expect(saveTaskEdit(tasks, edits, "p1", entry.id)).resolves.toBe("saved");
    expect(services.update).toHaveBeenCalledWith("p1", entry.id, "sha-1", { title: "Renamed" });
    expect(hasTaskEdits(edits.getState(), "p1", entry.id)).toBe(false);
    expect(tasks.getState().details[`p1\n${entry.id}`]).toBeUndefined();
  });

  it("nothing left to send (Claude made the same change): the edit is dropped without a write", async () => {
    const { tasks, services, edits } = setup();
    services.show.mockImplementation(async (): Promise<TaskDetail> =>
      taskDetail({ ...entry, title: "Renamed", sha256: "sha-3" }),
    );
    await expect(saveTaskEdit(tasks, edits, "p1", entry.id)).resolves.toBe("unchanged");
    expect(services.update).not.toHaveBeenCalled();
    expect(taskIdsWithEdits(edits.getState(), "p1")).toEqual([]);
  });

  it("a refused save or a task gone keeps the edit and says why", async () => {
    const { tasks, services, edits } = setup();
    services.update.mockImplementation(async () => {
      throw new IpcError("Changed", "the task changed since");
    });
    await expect(saveTaskEdit(tasks, edits, "p1", entry.id)).resolves.toEqual({
      failed: "the task changed since",
    });
    expect(hasTaskEdits(edits.getState(), "p1", entry.id)).toBe(true);
    services.show.mockImplementation(async () => {
      throw new IpcError("NotFound", "no such task");
    });
    const result = await saveTaskEdit(tasks, edits, "p1", entry.id);
    expect(result).not.toBe("saved");
    expect(hasTaskEdits(edits.getState(), "p1", entry.id)).toBe(true);
  });

  it("a closed project's edits are forgotten, the others kept", () => {
    const edits = createTaskEdits();
    edits.getState().change("p1", taskDetail(entry), { title: "One" });
    edits.getState().change("p2", taskDetail(entry), { title: "Two" });
    edits.getState().forget("p1");
    expect(taskIdsWithEdits(edits.getState(), "p1")).toEqual([]);
    expect(taskIdsWithEdits(edits.getState(), "p2")).toEqual([entry.id]);
  });
});
