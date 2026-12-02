// T-TASK-e — the kanban board of the Tasks window: five columns, live, cards, keyboard and pointer moves.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TasksSummary } from "../../ipc/types";
import { movedEntries } from "../../state/tasks";
import { fakeTasks, taskEntry, tasksOf, tasksSummary, tid } from "../../test/taskFixtures";
import { boardColumns, dropAction, nextColumn, TaskBoard } from "./TaskBoard";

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
    <TaskBoard
      projectId="p1"
      projectName="my-project"
      tasks={f.tasks}
      openTask={openTask}
      notify={notify}
    />,
  );
  await act(async () => undefined);
  return { ...f, openTask, notify };
}

const column = (name: RegExp) => screen.getByRole("region", { name });
const cardIds = (el: HTMLElement) =>
  Array.from(el.querySelectorAll<HTMLButtonElement>("[data-task-card]")).map(
    (c) => c.dataset.taskCard,
  );
const card = (id: string) => document.querySelector<HTMLButtonElement>(`[data-task-card='${id}']`)!;
const flush = () => act(async () => undefined);

describe("the board's rules", () => {
  it("columns: Todo in backlog order, the open statuses, Done the latest 20", () => {
    const done = Array.from({ length: 23 }, (_, i) =>
      taskEntry({ id: tid(100 + i), status: "done" }),
    );
    const { columns, doneTotal } = boardColumns([
      ...tasksOf("todo", "in_progress", "blocked", "in_review", "todo"),
      ...done,
    ]);
    expect(columns.todo.map((e) => e.id)).toEqual([tid(1), tid(5)]);
    expect(columns.in_progress.map((e) => e.id)).toEqual([tid(2)]);
    expect(columns.blocked.map((e) => e.id)).toEqual([tid(3)]);
    expect(columns.in_review.map((e) => e.id)).toEqual([tid(4)]);
    expect(columns.done).toHaveLength(20);
    expect(columns.done[0]!.id).toBe(tid(100));
    expect(doneTotal).toBe(23);
  });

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

  it("nextColumn steps left and right, null past the ends", () => {
    expect(nextColumn("todo", -1)).toBeNull();
    expect(nextColumn("todo", 1)).toBe("in_progress");
    expect(nextColumn("in_review", 1)).toBe("done");
    expect(nextColumn("done", 1)).toBeNull();
  });
});

describe("TaskBoard", () => {
  it("shows five columns with cards: ID, title, labels, blocked reason, last log line", async () => {
    const entries = tasksOf("todo", "in_progress", "blocked", "in_review", "done");
    entries[0] = {
      ...entries[0]!,
      labels: ["bug"],
      lastLog: { at: "2026-11-29 15:40", by: "claude", text: "started." },
    };
    await show(tasksSummary(entries));
    expect(cardIds(column(/^Todo/))).toEqual([tid(1)]);
    expect(cardIds(column(/^In Progress/))).toEqual([tid(2)]);
    expect(cardIds(column(/^Blocked/))).toEqual([tid(3)]);
    expect(cardIds(column(/^In Review/))).toEqual([tid(4)]);
    expect(cardIds(column(/^Done/))).toEqual([tid(5)]);
    expect(card(tid(1))).toHaveTextContent("Task 1");
    expect(card(tid(1))).toHaveTextContent("bug");
    expect(card(tid(1))).toHaveTextContent("2026-11-29 15:40 claude: started.");
    expect(card(tid(3))).toHaveTextContent("Blocked: waiting");
  });

  it("is live: a pushed summary moves the cards", async () => {
    const f = await show(tasksSummary(tasksOf("todo", "todo")));
    act(() => f.push(tasksSummary(tasksOf("in_progress", "todo"))));
    await flush();
    expect(cardIds(column(/^In Progress/))).toEqual([tid(1)]);
    expect(cardIds(column(/^Todo/))).toEqual([tid(2)]);
  });

  it("a click or Enter opens the task; arrows move between cards and columns", async () => {
    const f = await show(tasksSummary(tasksOf("todo", "todo", "in_review")));
    fireEvent.click(card(tid(2)));
    expect(f.openTask).toHaveBeenCalledWith(tid(2));
    // One tab stop.
    expect(card(tid(2))).toHaveAttribute("tabindex", "0");
    expect(card(tid(1))).toHaveAttribute("tabindex", "-1");
    act(() => card(tid(1)).focus());
    fireEvent.keyDown(card(tid(1)), { key: "ArrowDown" });
    expect(card(tid(2))).toHaveFocus();
    // Right skips the empty In Progress and Blocked columns.
    fireEvent.keyDown(card(tid(2)), { key: "ArrowRight" });
    expect(card(tid(3))).toHaveFocus();
    fireEvent.keyDown(card(tid(3)), { key: "ArrowLeft" });
    expect(card(tid(1))).toHaveFocus();
  });

  it("Alt+Down reorders Todo; Alt+Right moves the task to the next column's status", async () => {
    let entries = tasksOf("todo", "todo");
    const f = await show(tasksSummary(entries));
    let revision = 10;
    f.services.reorder.mockImplementation(async (_p, taskId, position) => {
      entries = movedEntries(entries, taskId, position);
      return tasksSummary(entries, { revision: ++revision });
    });
    act(() => card(tid(1)).focus());
    fireEvent.keyDown(card(tid(1)), { key: "ArrowDown", altKey: true });
    await flush();
    expect(f.services.reorder).toHaveBeenLastCalledWith("p1", tid(1), { to: "todo", index: 1 });
    expect(cardIds(column(/^Todo/))).toEqual([tid(2), tid(1)]);
    expect(card(tid(1))).toHaveFocus();
    fireEvent.keyDown(card(tid(2)), { key: "ArrowRight", altKey: true });
    await flush();
    expect(f.services.setStatus).toHaveBeenLastCalledWith("p1", tid(2), "in_progress");
  });

  it("moving to Blocked asks for the reason first; Escape cancels", async () => {
    const f = await show(tasksSummary(tasksOf("in_progress")));
    act(() => card(tid(1)).focus());
    fireEvent.keyDown(card(tid(1)), { key: "ArrowRight", altKey: true });
    await flush();
    const reason = screen.getByRole("textbox", { name: "The reason" });
    expect(reason).toHaveFocus();
    expect(f.services.setStatus).not.toHaveBeenCalled();
    fireEvent.change(reason, { target: { value: " the API key " } });
    fireEvent.keyDown(reason, { key: "Enter" });
    await flush();
    expect(f.services.setStatus).toHaveBeenLastCalledWith("p1", tid(1), "blocked", "the API key");
    // The context menu has every column.
    fireEvent.contextMenu(card(tid(1)));
    const menu = screen.getByRole("menu", { name: `${tid(1)} actions` });
    expect(within(menu).getByRole("menuitem", { name: /Move to Done/ })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: /Move to In Progress/ })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Move to Blocked/ }));
    await flush();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "The reason" }), { key: "Escape" });
    await flush();
    expect(screen.queryByRole("textbox", { name: "The reason" })).toBeNull();
  });

  it("dragging a card to another column changes its status; into Todo it lands at the gap", async () => {
    const entries = tasksOf("todo", "todo", "in_progress");
    const f = await show(tasksSummary(entries));
    const todoCards = [card(tid(1)), card(tid(2))];
    todoCards.forEach((c, i) => {
      c.getBoundingClientRect = () => ({ top: i * 20, bottom: i * 20 + 20, height: 20 }) as DOMRect;
    });
    const review = column(/^In Review/);
    let over: Element = review;
    (document as { elementFromPoint?: unknown }).elementFromPoint = () => over;

    fireEvent.pointerDown(card(tid(1)), { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(window, { buttons: 1, clientX: 300, clientY: 5 });
    expect(review).toHaveClass("board__column--drop");
    expect(card(tid(1))).toHaveClass("board__card--dragging");
    fireEvent.pointerUp(window, { clientX: 300, clientY: 5 });
    fireEvent.click(card(tid(1)), { detail: 1 }); // the click after the release opens nothing
    await flush();
    expect(f.openTask).not.toHaveBeenCalled();
    expect(f.services.setStatus).toHaveBeenLastCalledWith("p1", tid(1), "in_review");

    // The in-progress card dropped on the upper half of the first todo card: Todo, at the top.
    over = todoCards[0]!;
    fireEvent.pointerDown(card(tid(3)), { button: 0, clientX: 300, clientY: 5 });
    fireEvent.pointerMove(window, { buttons: 1, clientX: 5, clientY: 4 });
    expect(todoCards[0]).toHaveClass("board__card--drop-before");
    fireEvent.pointerUp(window, { clientX: 5, clientY: 4 });
    await flush();
    expect(f.services.setStatus).toHaveBeenLastCalledWith("p1", tid(3), "todo");
    expect(f.services.reorder).toHaveBeenLastCalledWith("p1", tid(3), { to: "todo", index: 0 });
  });

  it("Escape cancels a drag", async () => {
    const f = await show(tasksSummary(tasksOf("todo", "in_progress")));
    (document as { elementFromPoint?: unknown }).elementFromPoint = () => column(/^In Progress/);
    fireEvent.pointerDown(card(tid(1)), { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(window, { buttons: 1, clientX: 300, clientY: 5 });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(window, { clientX: 300, clientY: 5 });
    await flush();
    expect(f.services.setStatus).not.toHaveBeenCalled();
    expect(card(tid(1))).not.toHaveClass("board__card--dragging");
  });

  it("a refused move is reported", async () => {
    const f = await show(tasksSummary(tasksOf("todo")));
    f.services.setStatus.mockRejectedValueOnce({ kind: "Unavailable", message: "not writable" });
    fireEvent.keyDown(card(tid(1)), { key: "ArrowRight", altKey: true });
    await flush();
    expect(f.notify).toHaveBeenCalledWith(`Could not set ${tid(1)} to In Progress: not writable`);
  });

  it("says why there is no board: no tasks/ folder yet", async () => {
    await show(tasksSummary([], { unavailable: { reason: "noFolder", detail: null } }));
    expect(screen.getByText(/no tasks\/ folder yet/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /^Todo/ })).toBeNull();
  });
});
