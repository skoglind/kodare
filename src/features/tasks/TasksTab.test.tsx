import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TaskDetail, TasksSummary } from "../../ipc/types";

import { noDocuments } from "../../test/fixtures";
import { fakeTasks, taskDetail, tasksOf, tasksSummary, tid } from "../../test/taskFixtures";

import { WidgetPane } from "../../widgets/WidgetPane";
import { tasksTab } from "./TasksTab";

async function show(first: TasksSummary) {
  const f = fakeTasks(first);
  f.tasks.getState().track("p1");
  await act(async () => {
    await f.tasks.getState().start();
  });
  const notify = vi.fn();
  render(
    <WidgetPane
      projectId="p1"
      definition={tasksTab({
        tasks: f.tasks,
        documents: noDocuments,
        openTask: vi.fn(),
        openWindow: vi.fn(),
        notify,
        copy: vi.fn(),
        initialize: vi.fn(),
      })}
      shown
      openFile={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { ...f, notify };
}

const row = (id: string) => document.querySelector<HTMLButtonElement>(`[data-task-row='${id}']`)!;
const flush = () => act(async () => undefined);

describe("Tasks tab", () => {
  it("a refused Block keeps the reason", async () => {
    const f = await show(tasksSummary(tasksOf("todo")));
    fireEvent.contextMenu(row(tid(1)));
    fireEvent.click(screen.getByRole("menuitem", { name: "Set to Blocked…" }));
    const reason = screen.getByRole("textbox", { name: `Why is ${tid(1)} blocked?` });
    fireEvent.change(reason, { target: { value: "needs the API key" } });
    f.services.setStatus.mockRejectedValueOnce({ kind: "Io", message: "disk full" });
    fireEvent.submit(reason);
    await flush();
    expect(reason).toHaveValue("needs the API key");
  });

  it("Delete… asks first and deletes only the version shown; a refusal stays in the card", async () => {
    const f = await show(tasksSummary(tasksOf("todo")));
    fireEvent.contextMenu(row(tid(1)));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    await flush();
    expect(f.services.delete).not.toHaveBeenCalled();
    f.services.delete.mockRejectedValueOnce({ kind: "Changed", message: "changed since" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await flush();
    expect(f.services.delete).toHaveBeenCalledExactlyOnceWith("p1", tid(1), "sha-1");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("changed since");
  });

  it("a new task's title stays when the task could not be added", async () => {
    const f = await show(tasksSummary(tasksOf("todo")));
    const input = screen.getByRole("textbox", { name: "New task title" });
    f.services.create.mockRejectedValueOnce({ kind: "Invalid", message: "title too long" });
    fireEvent.change(input, { target: { value: "Again" } });
    fireEvent.submit(input);
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not add the task: title too long");
    expect(input).toHaveValue("Again");
  });

  it("quick-add keeps what is typed while the task is being added", async () => {
    const f = await show(tasksSummary(tasksOf("todo")));
    let answer!: (d: TaskDetail) => void;
    f.services.create.mockImplementationOnce(
      () => new Promise<TaskDetail>((resolve) => (answer = resolve)),
    );
    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "One" } });
    fireEvent.submit(input);
    await flush();
    fireEvent.change(input, { target: { value: "Two" } });
    await act(async () => answer(taskDetail(tasksOf("todo")[0]!)));
    expect(input).toHaveValue("Two");
  });
});
