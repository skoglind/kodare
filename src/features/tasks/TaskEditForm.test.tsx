import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { fakeTasks, taskDetail, taskEntry, tasksSummary } from "../../test/taskFixtures";
import { TaskEditForm } from "./TaskEditForm";
import { createTaskEdits, FIELD, FIELD_KEYS, saveTaskEdit, taskIdsWithEdits } from "./taskEdits";

it.each(FIELD_KEYS)(
  "%s: typed in the form, kept over a restart, named in a conflict, and saved",
  async (key) => {
    const entry = taskEntry({ status: "blocked", blockedReason: "Waits" });
    const { tasks, services } = fakeTasks(tasksSummary([entry]));
    const typed = createTaskEdits();
    render(
      <TaskEditForm
        projectId="p1"
        detail={taskDetail(entry)}
        tasks={tasks}
        edits={typed}
        announce={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: FIELD[key].name }), {
      target: { value: "Mine" },
    });
    cleanup();

    const edits = createTaskEdits();
    edits.getState().restore("p1", JSON.parse(JSON.stringify(typed.getState().keep("p1"))));
    expect(taskIdsWithEdits(edits.getState(), "p1")).toEqual([entry.id]);

    const mine = FIELD[key].parse("Mine");
    const theirs = FIELD[key].parse("Theirs");
    services.show.mockResolvedValueOnce({ ...taskDetail(entry), [key]: theirs });
    expect(await saveTaskEdit(tasks, edits, "p1", entry.id)).toEqual({
      failed: `${FIELD[key].name} changed in the task's file too; open the task to see both and choose.`,
    });

    services.update.mockResolvedValue({ ...taskDetail(entry), [key]: mine, sha256: "sha-2" });
    expect(await saveTaskEdit(tasks, edits, "p1", entry.id)).toBe("saved");
    expect(services.update).toHaveBeenCalledExactlyOnceWith("p1", entry.id, "sha-1", {
      [key]: mine,
    });
    expect(edits.getState().edits).toEqual({});
  },
);
