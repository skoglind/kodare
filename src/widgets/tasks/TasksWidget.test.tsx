// T-TASK-d — the Tasks widget on the Explorer side: In Progress, Blocked, In Review and the next three in the backlog.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EffectiveSettings, TasksSummary } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { fakeTasks, taskEntry, tasksOf, tasksSummary, tid } from "../../test/taskFixtures";
import { mouseClick } from "../../test/selection";
import { WorkspacePanel } from "../WorkspacePanel";
import { returnToTaskRow } from "./focusReturn";
import { tasksWidget, type TasksWidgetServices } from "./TasksWidget";

async function show(first: TasksSummary, extra: Partial<TasksWidgetServices> = {}) {
  const f = fakeTasks(first);
  f.tasks.getState().track("p1");
  await act(async () => {
    await f.tasks.getState().start();
  });
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: {
        widgets: [
          { id: "decisions", visible: true },
          { id: "tasks", visible: true },
        ],
      },
    } as unknown as EffectiveSettings,
  });
  const openTask = vi.fn();
  const openWindow = vi.fn();
  render(
    <WorkspacePanel
      projectId="p1"
      services={{
        widgets: [
          tasksWidget({
            tasks: f.tasks,
            projectName: () => "my-project",
            openTask,
            openWindow,
            ...extra,
          }),
        ],
        settings,
        openFile: vi.fn(),
        tasks: {
          store: f.tasks,
          tab: tasksWidget({ tasks: f.tasks, projectName: () => "", openTask }),
        },
      }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return {
    ...f,
    openTask,
    openWindow,
    section: () => screen.queryByRole("region", { name: /Tasks/ }),
  };
}

const rowsOf = (section: HTMLElement) =>
  Array.from(section.querySelectorAll<HTMLButtonElement>("[data-task-row]"));

describe("Tasks widget", () => {
  it("lists In Progress, Blocked, In Review and the next three of the backlog, in that order", async () => {
    const entries = tasksOf(
      "todo",
      "in_progress",
      "todo",
      "blocked",
      "todo",
      "in_review",
      "todo",
      "done",
    );
    entries[1] = { ...entries[1]!, labels: ["bug"], assignee: "user" };
    const { section } = await show(tasksSummary(entries));
    const s = section()!;
    expect(rowsOf(s).map((r) => r.dataset.taskRow)).toEqual([
      tid(2),
      tid(4),
      tid(6),
      tid(1),
      tid(3),
      tid(5),
    ]);
    expect(within(s).getByRole("region", { name: "Blocked" })).toHaveTextContent(
      "Blocked: waiting",
    );
    expect(within(s).getByRole("region", { name: "Next up" })).toHaveTextContent(
      "(+1 in the backlog)",
    );
    expect(within(s).getByRole("img", { name: "Assigned to you" })).toBeInTheDocument();
    // The header counts the tasks in progress.
    expect(s.querySelector(".widget__count")).toHaveTextContent("1");
    expect(s).not.toHaveTextContent("Task 8"); // done tasks are the tab's
  });

  it("a row opens the task (click or Enter); the rows are one tab stop with arrow keys", async () => {
    const { section, openTask } = await show(tasksSummary(tasksOf("in_progress", "todo", "todo")));
    const rows = rowsOf(section()!);
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    mouseClick(rows[1]!);
    expect(openTask).toHaveBeenCalledWith("p1", tid(2));
    act(() => rows[1]!.focus());
    fireEvent.keyDown(rows[1]!, { key: "ArrowDown" });
    expect(rows[2]).toHaveFocus();
    fireEvent.keyDown(rows[2]!, { key: "Home" });
    expect(rows[0]).toHaveFocus();
    // The task document's Esc comes back to the row (T-TASK-e).
    expect(returnToTaskRow("p1", tid(3))).toBe(true);
    expect(rows[2]).toHaveFocus();
    expect(returnToTaskRow("p1", "TASK-000099")).toBe(false);
  });

  it("a row's menu opens the task or deletes it after a confirmation (TASK-000050)", async () => {
    const f = await show(tasksSummary(tasksOf("in_progress", "todo")));
    const rows = rowsOf(f.section()!);
    act(() => rows[1]!.focus());
    fireEvent.keyDown(rows[1]!, { key: "F10", shiftKey: true });
    const menu = screen.getByRole("menu", { name: `${tid(2)} actions` });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open" }));
    expect(f.openTask).toHaveBeenCalledWith("p1", tid(2));
    fireEvent.contextMenu(rows[0]!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await act(async () => undefined);
    expect(f.services.delete).toHaveBeenCalledWith("p1", tid(1), "sha-1");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("follows Claude's changes live", async () => {
    const { section, push } = await show(tasksSummary(tasksOf("todo")));
    expect(within(section()!).queryByRole("region", { name: "In Progress" })).toBeNull();
    act(() =>
      push(tasksSummary([taskEntry({ id: tid(1), title: "Task 1", status: "in_progress" })])),
    );
    expect(within(section()!).getByRole("region", { name: "In Progress" })).toHaveTextContent(
      "Task 1",
    );
  });

  it("Open Tasks window; a quiet line when there is nothing to do; invalid files counted", async () => {
    const { section, openWindow } = await show(
      tasksSummary(tasksOf("done"), {
        counts: {
          todo: 0,
          inProgress: 0,
          inReview: 0,
          blocked: 0,
          done: 1,
          invalid: 2,
          incomplete: 0,
          archived: 0,
        },
      }),
    );
    const s = section()!;
    expect(s).toHaveTextContent("Nothing in progress and the backlog is empty in my-project.");
    expect(s).toHaveTextContent("2 invalid task files");
    fireEvent.click(within(s).getByRole("button", { name: "Open Tasks window" }));
    expect(openWindow).toHaveBeenCalledWith("p1");
  });

  it("is hidden while the AI workspace has no tasks/ folder, and says why tasks/ cannot be read", async () => {
    const none = await show(
      tasksSummary([], { unavailable: { reason: "noFolder", detail: null } }),
    );
    expect(none.section()).toBeNull();
    act(() =>
      none.push(tasksSummary([], { unavailable: { reason: "unreadable", detail: "denied" } })),
    );
    expect(none.section()).toHaveTextContent("Kodare cannot read the tasks/ folder: denied.");
  });

  it("shows task text as text, with hidden characters made visible", async () => {
    const { section } = await show(
      tasksSummary([taskEntry({ title: "<b>bold</b> ‮evil", status: "in_progress" })]),
    );
    const s = section()!;
    expect(s.querySelector("b")).toBeNull();
    expect(s).toHaveTextContent("<b>bold</b> �evil");
  });
});
