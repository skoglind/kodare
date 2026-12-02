// T-TASK-e — the Tasks window: its header (project switcher with counts, options), the board of the shown project,
// a card opening the task in this window (TASK-000053) or in the main window, Ctrl+W.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TasksWindowSnapshot } from "../ipc/types";
import { fakeTasks, tasksOf, tasksSummary, tid } from "../test/taskFixtures";
import { createTasksWindowState } from "./tasksWindowState";
import { countsText, TasksWindowApp } from "./TasksWindowApp";

async function show() {
  const f = fakeTasks(tasksSummary(tasksOf("todo", "in_progress", "blocked")));
  f.tasks.getState().track("p1");
  await act(async () => {
    await f.tasks.getState().start();
  });
  const services = {
    listen: vi.fn(async () => undefined),
    setOptions: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    openTask: vi.fn(async () => undefined),
  };
  const win = createTasksWindowState(services);
  await act(async () => {
    await win.getState().start();
  });
  const snapshot: TasksWindowSnapshot = {
    projects: [{ id: "p1", name: "my-project", root: "/home/u/my-project" }],
    active: "p1",
    request: null,
    alwaysOnTop: false,
    reopenAtStart: true,
  };
  render(<TasksWindowApp window={win} tasks={f.tasks} />);
  act(() => win.getState().apply(snapshot));
  await act(async () => undefined);
  return { ...f, win, windowServices: services };
}

describe("Tasks window", () => {
  it("shows the active project's board with its counts and options", async () => {
    await show();
    const select = screen.getByRole("combobox", { name: "Project" });
    expect(select).toHaveValue("p1");
    expect(screen.getByRole("option")).toHaveTextContent(
      "my-project (active tab) — 1 in progress · 1 blocked · 1 to do",
    );
    expect(screen.getByRole("region", { name: /^Todo/ })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Follow the active tab" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Open at start" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Always on top" })).not.toBeChecked();
  });

  it("a card opens its task beside the board; × and Esc close it, the focus back on the card (TASK-000053)", async () => {
    const f = await show();
    const card = document.querySelector<HTMLElement>(`[data-task-card='${tid(2)}']`)!;
    fireEvent.click(card);
    await act(async () => undefined);
    const pane = screen.getByRole("region", { name: "Opened task" });
    expect(f.services.show).toHaveBeenCalledWith("p1", tid(2));
    expect(f.windowServices.openTask).not.toHaveBeenCalled();
    // The board stays beside it.
    expect(screen.getByRole("region", { name: /^Todo/ })).toBeInTheDocument();
    expect(pane).toHaveTextContent(tid(2));

    fireEvent.click(screen.getByRole("button", { name: "Close the task" }));
    expect(screen.queryByRole("region", { name: "Opened task" })).toBeNull();

    fireEvent.click(card);
    await act(async () => undefined);
    fireEvent.keyDown(screen.getByRole("region", { name: "Opened task" }), { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Opened task" })).toBeNull();
    await act(async () => new Promise((r) => requestAnimationFrame(() => r(undefined))));
    expect(card).toHaveFocus();
  });

  it("the task pane saves through the window's store; Open in main window; Ctrl+W closes the window", async () => {
    const f = await show();
    fireEvent.click(document.querySelector(`[data-task-card='${tid(2)}']`)!);
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Open in main window" }));
    await act(async () => undefined);
    expect(f.windowServices.openTask).toHaveBeenCalledWith("p1", tid(2));
    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    await act(async () => undefined);
    expect(f.windowServices.close).toHaveBeenCalled();
  });

  it("another project's task does not show after a switch", async () => {
    const f = await show();
    fireEvent.click(document.querySelector(`[data-task-card='${tid(2)}']`)!);
    await act(async () => undefined);
    expect(screen.getByRole("region", { name: "Opened task" })).toBeInTheDocument();
    act(() =>
      f.win.getState().apply({
        projects: [
          { id: "p1", name: "my-project", root: "/home/u/my-project" },
          { id: "p2", name: "other", root: "/home/u/other" },
        ],
        active: "p2",
        request: null,
        alwaysOnTop: false,
        reopenAtStart: true,
      }),
    );
    expect(screen.queryByRole("region", { name: "Opened task" })).toBeNull();
  });

  it("says when no project is open", async () => {
    const f = await show();
    act(() =>
      f.win.getState().apply({
        projects: [],
        active: null,
        request: null,
        alwaysOnTop: false,
        reopenAtStart: false,
      }),
    );
    expect(screen.getByText("No project open")).toBeInTheDocument();
  });

  it("countsText: nothing while unknown", () => {
    expect(countsText(undefined)).toBe("");
    expect(countsText({ kind: "loading" })).toBe("");
  });
});
