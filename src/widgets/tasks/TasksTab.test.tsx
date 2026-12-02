// T-TASK-d — the Tasks tab: five groups, reorder Todo by keyboard, menu and pointer drag, quick-add, status menu.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskEntry, TasksSummary } from "../../ipc/types";
import { movedEntries } from "../../state/tasks";
import { deferred } from "../../test/fixtures";
import { fakeTasks, taskEntry, tasksOf, tasksSummary, tid } from "../../test/taskFixtures";
import { mouseClick } from "../../test/selection";
import { WidgetFrame } from "../WidgetFrame";
import { dropIndex, tasksTab } from "./TasksTab";

afterEach(() => {
  // jsdom has no elementFromPoint; a test that drags defines it.
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
});

async function show(first: TasksSummary) {
  const f = fakeTasks(first);
  f.tasks.getState().track("p1");
  await act(async () => {
    await f.tasks.getState().start();
  });
  const openTask = vi.fn();
  const notify = vi.fn();
  render(
    <WidgetFrame
      projectId="p1"
      definition={tasksTab({
        tasks: f.tasks,
        projectName: () => "my-project",
        openTask,
        openWindow: vi.fn(),
        notify,
      })}
      domKey="tasks-tab"
      collapsed={false}
      standalone
      shown
      onCollapse={vi.fn()}
      openFile={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { ...f, openTask, notify };
}

const group = (name: RegExp) => screen.getByRole("region", { name });
const rowIds = (el: HTMLElement) =>
  Array.from(el.querySelectorAll<HTMLButtonElement>("[data-task-row]")).map(
    (r) => r.dataset.taskRow,
  );
const row = (id: string) => document.querySelector<HTMLButtonElement>(`[data-task-row='${id}']`)!;
const flush = () => act(async () => undefined);

describe("Tasks tab", () => {
  it("shows five groups with counts; Done is folded and shows the latest 20", async () => {
    const done = Array.from({ length: 22 }, (_, i) =>
      taskEntry({ id: tid(100 + i), title: `Done ${i}`, status: "done" }),
    );
    const open = tasksOf("todo", "in_progress", "blocked", "in_review", "todo");
    open[0] = { ...open[0]!, labels: ["bug", "ui"] };
    await show(tasksSummary([...open, ...done]));
    expect(rowIds(group(/^In Progress/))).toEqual([tid(2)]);
    expect(rowIds(group(/^Blocked/))).toEqual([tid(3)]);
    expect(group(/^Blocked/)).toHaveTextContent("Blocked: waiting");
    expect(rowIds(group(/^In Review/))).toEqual([tid(4)]);
    expect(rowIds(group(/^Todo/))).toEqual([tid(1), tid(5)]);
    expect(group(/^Todo/)).toHaveTextContent("bugui");
    const fold = within(group(/^Done/)).getByRole("button", { name: /Done/ });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(rowIds(group(/^Done/))).toEqual([]);
    fireEvent.click(fold);
    expect(rowIds(group(/^Done/))).toHaveLength(20);
    expect(group(/^Done/)).toHaveTextContent("The latest 20 of 22.");
  });

  it("Alt+Down / Alt+Up move a todo task one place at once, keeping the focus; Alt+Home to the top", async () => {
    let entries = tasksOf("todo", "todo", "todo");
    const f = await show(tasksSummary(entries));
    // The backend answers each move with the moved order.
    let revision = 10;
    f.services.reorder.mockImplementation(async (_p, taskId, position) => {
      entries = movedEntries(entries, taskId, position);
      return tasksSummary(entries, { revision: ++revision });
    });
    act(() => row(tid(1)).focus());
    fireEvent.keyDown(row(tid(1)), { key: "ArrowDown", altKey: true });
    await flush();
    expect(f.services.reorder).toHaveBeenLastCalledWith("p1", tid(1), { to: "todo", index: 1 });
    expect(rowIds(group(/^Todo/))).toEqual([tid(2), tid(1), tid(3)]);
    expect(row(tid(1))).toHaveFocus();
    fireEvent.keyDown(row(tid(3)), { key: "Home", altKey: true });
    await flush();
    expect(f.services.reorder).toHaveBeenLastCalledWith("p1", tid(3), { to: "top" });
    expect(rowIds(group(/^Todo/))).toEqual([tid(3), tid(2), tid(1)]);
    // Nothing above the top.
    const calls = f.services.reorder.mock.calls.length;
    fireEvent.keyDown(row(tid(3)), { key: "ArrowUp", altKey: true });
    await flush();
    expect(f.services.reorder.mock.calls.length).toBe(calls);
  });

  it("a refused move is reported and the order goes back", async () => {
    const f = await show(tasksSummary(tasksOf("todo", "todo")));
    f.services.reorder.mockRejectedValueOnce({ kind: "Unavailable", message: "not writable" });
    fireEvent.keyDown(row(tid(2)), { key: "ArrowUp", altKey: true });
    await flush();
    expect(f.notify).toHaveBeenCalledWith(`Could not move ${tid(2)}: not writable`);
    expect(rowIds(group(/^Todo/))).toEqual([tid(1), tid(2)]);
  });

  it("the context menu moves a todo task and changes a status; Blocked asks for the reason", async () => {
    const f = await show(tasksSummary(tasksOf("todo", "todo", "in_progress")));
    fireEvent.contextMenu(row(tid(1)));
    const menu = screen.getByRole("menu", { name: `${tid(1)} actions` });
    expect(within(menu).getByRole("menuitem", { name: /Move to top/ })).toBeDisabled();
    expect(within(menu).queryByRole("menuitem", { name: "Set to Todo" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Move to bottom/ }));
    await flush();
    expect(f.services.reorder).toHaveBeenLastCalledWith("p1", tid(1), { to: "bottom" });

    // From the keyboard: Shift+F10 on an in-progress task; no moves there.
    act(() => row(tid(3)).focus());
    fireEvent.keyDown(row(tid(3)), { key: "F10", shiftKey: true });
    const menu2 = screen.getByRole("menu");
    expect(within(menu2).queryByRole("menuitem", { name: /Move/ })).toBeNull();
    fireEvent.click(within(menu2).getByRole("menuitem", { name: "Set to In Review" }));
    await flush();
    expect(f.services.setStatus).toHaveBeenLastCalledWith("p1", tid(3), "in_review");

    fireEvent.contextMenu(row(tid(2)));
    fireEvent.click(screen.getByRole("menuitem", { name: "Set to Blocked…" }));
    await flush();
    const reason = screen.getByRole("textbox", { name: `Why is ${tid(2)} blocked?` });
    expect(reason).toHaveFocus();
    expect(screen.getByRole("button", { name: "Block" })).toBeDisabled();
    fireEvent.change(reason, { target: { value: "  needs the API key " } });
    fireEvent.submit(reason);
    await flush();
    expect(f.services.setStatus).toHaveBeenLastCalledWith(
      "p1",
      tid(2),
      "blocked",
      "needs the API key",
    );
    expect(screen.queryByRole("textbox", { name: /blocked\?/ })).toBeNull();
  });

  it("a done task's menu archives it; Delete… asks first, Cancel keeps it (TASK-000050)", async () => {
    const f = await show(tasksSummary(tasksOf("todo", "done")));
    fireEvent.click(within(group(/^Done/)).getByRole("button", { name: /Done/ }));
    fireEvent.contextMenu(row(tid(2)));
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive" }));
    await flush();
    expect(f.services.archive).toHaveBeenCalledWith("p1", tid(2));

    // A todo task has no Archive; Delete… confirms first (from the keyboard: the card keeps the focus).
    act(() => row(tid(1)).focus());
    fireEvent.keyDown(row(tid(1)), { key: "F10", shiftKey: true });
    expect(screen.queryByRole("menuitem", { name: "Archive" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    await flush();
    const dialog = screen.getByRole("alertdialog", { name: `Delete ${tid(1)}` });
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await flush();
    expect(f.services.delete).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(row(tid(1))).toHaveFocus();

    fireEvent.contextMenu(row(tid(1)));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    await flush();
    // A refusal stays in the card with the reason; the version shown is what is checked.
    f.services.delete.mockRejectedValueOnce({ kind: "Changed", message: "changed since" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await flush();
    expect(f.services.delete).toHaveBeenLastCalledWith("p1", tid(1), "sha-1");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("changed since");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await flush();
    expect(f.services.delete).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Archived is folded; unfolded it reads the archive and opens a task (TASK-000050)", async () => {
    const old = taskEntry({ id: tid(7), title: "Old work", status: "done" });
    const f = fakeTasks(
      tasksSummary(tasksOf("todo"), { counts: { ...tasksSummary([]).counts, archived: 1 } }),
    );
    f.archive(old);
    f.tasks.getState().track("p1");
    await act(async () => {
      await f.tasks.getState().start();
    });
    const openTask = vi.fn();
    render(
      <WidgetFrame
        projectId="p1"
        definition={tasksTab({ tasks: f.tasks, projectName: () => "p", openTask })}
        domKey="tasks-tab"
        collapsed={false}
        standalone
        shown
        onCollapse={vi.fn()}
        openFile={vi.fn()}
      />,
    );
    await flush();
    const fold = within(group(/^Archived/)).getByRole("button", { name: /Archived/ });
    expect(fold).toHaveTextContent("Archived 1");
    expect(f.services.archived).not.toHaveBeenCalled();
    fireEvent.click(fold);
    await flush();
    expect(f.services.archived).toHaveBeenCalledWith("p1");
    expect(rowIds(group(/^Archived/))).toEqual([tid(7)]);
    mouseClick(row(tid(7)));
    expect(openTask).toHaveBeenCalledWith("p1", tid(7));
  });

  it("Escape in the blocked reason cancels and returns to the row", async () => {
    await show(tasksSummary(tasksOf("todo")));
    act(() => row(tid(1)).focus());
    fireEvent.keyDown(row(tid(1)), { key: "ContextMenu" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Set to Blocked…" }));
    await flush();
    fireEvent.keyDown(screen.getByRole("textbox", { name: /blocked\?/ }), { key: "Escape" });
    await flush();
    expect(screen.queryByRole("textbox", { name: /blocked\?/ })).toBeNull();
    expect(row(tid(1))).toHaveFocus();
  });

  it("quick-add creates a todo task; a refusal is shown at the field and keeps the text", async () => {
    const f = await show(tasksSummary(tasksOf("todo")));
    const input = screen.getByRole("textbox", { name: "New task title" });
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "  Write the manual  " } });
    fireEvent.submit(input);
    await flush();
    expect(f.services.create).toHaveBeenCalledWith("p1", "Write the manual");
    expect(input).toHaveValue("");
    f.services.create.mockRejectedValueOnce({ kind: "Invalid", message: "title too long" });
    fireEvent.change(input, { target: { value: "Again" } });
    fireEvent.submit(input);
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not add the task: title too long");
    expect(input).toHaveValue("Again");
  });

  it("a click opens the task; Up/Down move between rows of every group", async () => {
    const f = await show(tasksSummary(tasksOf("in_progress", "todo")));
    mouseClick(row(tid(2)));
    expect(f.openTask).toHaveBeenCalledWith("p1", tid(2));
    act(() => row(tid(1)).focus());
    fireEvent.keyDown(row(tid(1)), { key: "ArrowDown" });
    expect(row(tid(2))).toHaveFocus();
  });

  it("dragging a todo row with the pointer drops it in the gap under the pointer", async () => {
    const entries = tasksOf("todo", "todo", "todo");
    const f = await show(tasksSummary(entries));
    const answer = deferred<TasksSummary>();
    f.services.reorder.mockReturnValueOnce(answer.promise);
    // Rows 20 px high, one under the other.
    const rows = [row(tid(1)), row(tid(2)), row(tid(3))];
    rows.forEach((r, i) => {
      r.getBoundingClientRect = () => ({ top: i * 20, height: 20 }) as DOMRect;
    });
    (document as { elementFromPoint?: unknown }).elementFromPoint = (_x: number, y: number) =>
      rows[Math.min(2, Math.floor(y / 20))]!;
    fireEvent.pointerDown(rows[0]!, { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(window, { buttons: 1, clientX: 5, clientY: 52 });
    // The lower half of the third row: below it.
    expect(rows[2]).toHaveClass("tasks__row--drop-after");
    expect(rows[0]).toHaveClass("tasks__row--dragging");
    fireEvent.pointerUp(window, { clientX: 5, clientY: 52 });
    fireEvent.click(rows[0]!, { detail: 1 }); // the click after the release opens nothing
    await flush();
    expect(f.openTask).not.toHaveBeenCalled();
    expect(f.services.reorder).toHaveBeenCalledWith("p1", tid(1), { to: "todo", index: 2 });
    expect(rowIds(group(/^Todo/))).toEqual([tid(2), tid(3), tid(1)]);
    act(() =>
      answer.resolve(
        tasksSummary(movedEntries(entries, tid(1), { to: "todo", index: 2 }), { revision: 50 }),
      ),
    );
    await flush();
    expect(rowIds(group(/^Todo/))).toEqual([tid(2), tid(3), tid(1)]);
  });

  it("dropIndex: the place after the move, none where it would not move", () => {
    expect(dropIndex(0, 0)).toBeNull();
    expect(dropIndex(0, 1)).toBeNull();
    expect(dropIndex(0, 2)).toBe(1);
    expect(dropIndex(2, 0)).toBe(0);
    expect(dropIndex(1, 3)).toBe(2);
  });

  it("lists invalid task files and backlog.yaml problems", async () => {
    const problem = {
      code: "UnknownField",
      path: "x",
      message: "unknown key x",
      line: 2,
      column: 1,
    };
    await show(
      tasksSummary(tasksOf("todo") as TaskEntry[], {
        files: [{ name: "TASK-000009.md", status: "invalid", problems: [problem], detail: null }],
        backlogProblems: [{ ...problem, message: "not a task ID" }],
      }),
    );
    expect(screen.getByRole("region", { name: "Invalid task files" })).toHaveTextContent(
      "TASK-000009.md — unknown key x",
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "tasks/backlog.yaml has 1 problem (not a task ID)",
    );
  });
});
