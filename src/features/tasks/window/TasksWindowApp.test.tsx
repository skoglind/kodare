import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TasksWindowSnapshot } from "../../../ipc/types";
import {
  fakeTasks,
  taskDetail,
  taskEntry,
  tasksOf,
  tasksSummary,
  tid,
} from "../../../test/taskFixtures";
import { taskEdits } from "../taskEdits";
import { createTasksWindowState } from "./tasksWindowState";
import { TasksWindowApp } from "./TasksWindowApp";

const SNAPSHOT: TasksWindowSnapshot = {
  projects: [
    { id: "p1", name: "my-project", root: "/home/u/my-project", agent: "claude" as const },
  ],
  active: "p1",
  request: null,
  alwaysOnTop: false,
  closeAsked: 0,
  keepDrafts: true,
  keepAsked: null,
};

async function show() {
  const f = fakeTasks(tasksSummary(tasksOf("todo", "in_progress")));
  f.tasks.getState().track("p1");
  await act(async () => {
    await f.tasks.getState().start();
  });
  const services = {
    listen: vi.fn(async () => undefined),
    setAlwaysOnTop: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    closeHeard: vi.fn(async () => undefined),
    settle: vi.fn(async () => ["p1"]),
    openTask: vi.fn(async () => undefined),
  };
  const win = createTasksWindowState(services);
  await act(async () => {
    await win.getState().start();
  });
  render(<TasksWindowApp window={win} tasks={f.tasks} copy={vi.fn()} />);
  act(() => win.getState().apply(SNAPSHOT));
  await act(async () => undefined);
  return { ...f, win, close: services.close };
}

describe("Tasks window", () => {
  afterEach(() => taskEdits.setState({ edits: {} }));

  async function editedThenAskedToClose() {
    const f = await show();
    fireEvent.click(document.querySelector(`[data-task-card='${tid(2)}']`)!);
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "My edit" },
    });
    act(() => f.win.getState().apply({ ...SNAPSHOT, closeAsked: 1 }));
    await act(async () => undefined);
    return f;
  }

  it("asks before it closes with unsaved task edits; Cancel stays", async () => {
    const f = await editedThenAskedToClose();
    const dialog = screen.getByRole("alertdialog", {
      name: "Save the changes before closing the Tasks window?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(f.close).not.toHaveBeenCalled();
    expect(Object.keys(taskEdits.getState().edits)).toHaveLength(1);
  });

  it("Save saves the edits, then closes; a failed save keeps the window open", async () => {
    const f = await editedThenAskedToClose();
    f.services.update.mockRejectedValueOnce(new Error("the file changed"));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("the file changed");
    expect(f.close).not.toHaveBeenCalled();
    expect(Object.keys(taskEdits.getState().edits)).toHaveLength(1);

    f.services.update.mockImplementationOnce(async (_p, taskId) =>
      taskDetail(taskEntry({ id: taskId })),
    );
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(f.close).toHaveBeenCalledTimes(1));
    expect(f.services.update).toHaveBeenLastCalledWith("p1", tid(2), expect.any(String), {
      title: "My edit",
    });
    expect(taskEdits.getState().edits).toEqual({});
  });
});
