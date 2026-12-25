import { describe, expect, it } from "vitest";
import { IpcError } from "../../ipc/types";
import { fakeTasks, taskDetail, taskEntry, tasksSummary } from "../../test/taskFixtures";
import { changedFields, createTaskEdits, hasTaskEdits, saveTaskEdit, shownForm } from "./taskEdits";

const detail = taskDetail(taskEntry({ labels: ["bug"], refs: ["T-1"] }), {
  description: "Old text",
});

describe("task edits", () => {
  it("takes up what an older Kodare kept, without the version it wrote beside", () => {
    const edits = createTaskEdits();
    const kept = { origin: { title: "A task" }, fields: { title: "New title" } };
    edits.getState().restore("p1", { "TASK-000001": { base: "sha", ...kept }, "TASK-000002": 1 });
    expect(edits.getState().keep("p1")).toEqual({ "TASK-000001": kept });
  });

  it("a save sends what differs from the task now; untouched fields show the task as it is", () => {
    const edits = createTaskEdits();
    edits.getState().change("p1", detail, { labels: "bug, ui" });
    const edit = edits.getState().edits[`p1\n${detail.id}`];
    // Claude changed the description meanwhile: shown, and not sent.
    const now = { ...detail, sha256: "sha-2", description: "Claude's text" };
    expect(shownForm(edit, now)).toMatchObject({
      labels: "bug, ui",
      description: "Claude's text",
    });
    expect(changedFields(edit, now)).toEqual({ labels: ["bug", "ui"] });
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

describe("saving task edits from the close questions", () => {
  const entry = taskEntry({ labels: ["bug"] });
  const setup = () => {
    const fake = fakeTasks(tasksSummary([entry]));
    const edits = createTaskEdits();
    edits.getState().change("p1", taskDetail(entry), { title: "Renamed" });
    return { ...fake, edits };
  };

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
});
