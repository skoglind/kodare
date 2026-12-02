// T-TASK-e — the task document: fields as controls, status by hand (Blocked asks for the reason), Markdown fields
// with a preview, the log and a comment, live changes, Esc back to the task's row.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TaskDetail } from "../../../ipc/types";
import { fakeTasks, taskDetail, tasksOf, tasksSummary, tid } from "../../../test/taskFixtures";
import { registerTaskRowFocus } from "../../../widgets/tasks/focusReturn";
import { createTaskEdits } from "./taskEdits";
import { logLine, TaskView } from "./TaskView";

const flush = () => act(async () => undefined);

async function show(detailOver: Partial<TaskDetail> = {}) {
  const entries = tasksOf("in_progress", "todo");
  entries[0] = { ...entries[0]!, labels: ["bug"] };
  const f = fakeTasks(tasksSummary(entries));
  const first = taskDetail(entries[0]!, {
    description: "Fix the **PATH** order.",
    doneWhen: "- [ ] tests",
    log: [{ at: "2026-11-29 15:40", by: "claude", text: "started." }],
    ...detailOver,
  });
  f.services.show.mockResolvedValue(first);
  f.tasks.getState().track("p1");
  await act(async () => {
    await f.tasks.getState().start();
  });
  const edits = createTaskEdits();
  const notify = vi.fn();
  render(
    <TaskView projectId="p1" taskId={tid(1)} tasks={f.tasks} edits={edits} links={{ notify }} />,
  );
  await flush();
  return { ...f, edits, first, notify };
}

describe("TaskView", () => {
  it("shows the fields as controls, the Markdown rendered and the log", async () => {
    await show();
    expect(screen.getByRole("region", { name: `Task ${tid(1)}` })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Task 1");
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("in_progress");
    expect(screen.getByRole("combobox", { name: "Assignee" })).toHaveValue("claude");
    expect(screen.getByRole("textbox", { name: "Labels" })).toHaveValue("bug");
    // Rendered inert in a shadow root (as decision text).
    const description = screen.getByRole("group", { name: "Description" });
    expect(description.shadowRoot?.querySelector("strong")?.textContent).toBe("PATH");
    expect(screen.getByRole("list")).toHaveTextContent("2026-11-29 15:40 claude: started.");
    expect(logLine({ at: null, by: null, text: "free" })).toBe("free");
  });

  it("an edit is saved against the version shown, then dropped; Discard drops it", async () => {
    const f = await show();
    f.services.update.mockImplementation(async (_p, _t, _sha, fields) => ({
      ...f.first,
      ...fields,
      sha256: "sha-new",
      revision: 2,
    }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Keep PATH" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Assignee" }), {
      target: { value: "user" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await flush();
    expect(f.services.update).toHaveBeenCalledWith("p1", tid(1), f.first.sha256, {
      title: "Keep PATH",
      assignee: "user",
    });
    expect(f.edits.getState().edits).toEqual({});
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "Labels" }), {
      target: { value: "bug, ui" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.getByRole("textbox", { name: "Labels" })).toHaveValue("bug");
  });

  it("Ctrl+S saves; a refusal is shown and the edit kept", async () => {
    const f = await show();
    f.services.update.mockRejectedValueOnce({ kind: "Changed", message: "the file changed" });
    const title = screen.getByRole("textbox", { name: "Title" });
    fireEvent.change(title, { target: { value: "New" } });
    fireEvent.keyDown(title, { key: "s", ctrlKey: true });
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save: the file changed");
    expect(title).toHaveValue("New");
  });

  it("follows the task live: a change by Claude shows, the edit stays and says so", async () => {
    const f = await show();
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Mine" },
    });
    const changed = { ...f.first, sha256: "sha-2", revision: 2, description: "Claude's text" };
    f.services.show.mockResolvedValue(changed);
    act(() =>
      f.push(
        tasksSummary([
          { ...tasksOf("in_progress")[0]!, sha256: "sha-2" },
          ...tasksOf("in_progress", "todo").slice(1),
        ]),
      ),
    );
    await flush();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Mine");
    expect(screen.getByRole("group", { name: "Description" }).shadowRoot?.textContent).toContain(
      "Claude's text",
    );
    expect(screen.getByText(/changed in its file since you began editing/)).toBeInTheDocument();
  });

  it("the status changes at once; Blocked asks for the reason first", async () => {
    const f = await show();
    const status = screen.getByRole("combobox", { name: "Status" });
    fireEvent.change(status, { target: { value: "in_review" } });
    await flush();
    expect(f.services.setStatus).toHaveBeenLastCalledWith("p1", tid(1), "in_review");
    fireEvent.change(status, { target: { value: "blocked" } });
    const reason = screen.getByRole("textbox", { name: `Why is ${tid(1)} blocked?` });
    expect(reason).toHaveFocus();
    fireEvent.change(reason, { target: { value: " waiting " } });
    fireEvent.submit(reason);
    await flush();
    expect(f.services.setStatus).toHaveBeenLastCalledWith("p1", tid(1), "blocked", "waiting");
  });

  it("Edit shows the Markdown text; Esc there goes back to the preview", async () => {
    const f = await show();
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]!);
    const text = screen.getByRole("textbox", { name: "Description" });
    expect(text).toHaveFocus();
    fireEvent.change(text, { target: { value: "New text" } });
    fireEvent.keyDown(text, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await flush();
    expect(f.services.update).toHaveBeenLastCalledWith("p1", tid(1), f.first.sha256, {
      description: "New text",
    });
  });

  it("a comment goes to the log as one line", async () => {
    const f = await show();
    f.services.comment.mockResolvedValueOnce(f.first);
    const box = screen.getByRole("textbox", { name: "Comment" });
    fireEvent.change(box, { target: { value: "looks\n good" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    await flush();
    expect(f.services.comment).toHaveBeenCalledWith("p1", tid(1), "looks good");
    expect(box).toHaveValue("");
  });

  it("Esc returns to the task's row when a list shows it", async () => {
    await show();
    const focus = vi.fn(() => true);
    const stop = registerTaskRowFocus("p1", focus);
    fireEvent.keyDown(screen.getByRole("region", { name: `Task ${tid(1)}` }), { key: "Escape" });
    expect(focus).toHaveBeenCalledWith(tid(1));
    stop();
  });

  it("an archived task is read-only: no edit, status, comment, archive or delete (TASK-000050)", async () => {
    await show({ archived: true, status: "done", file: `archive/2026/${tid(1)}.md` });
    expect(screen.getByRole("note")).toHaveTextContent(
      `Archived in tasks/archive/2026/${tid(1)}.md: read-only.`,
    );
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveAttribute("readonly");
    expect(screen.getByRole("combobox", { name: "Status" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Assignee" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Archive|Delete/ })).toBeNull();
  });

  it("a done task is archived from its document; Delete… asks first (TASK-000050)", async () => {
    const f = await show({ status: "done" });
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await flush();
    expect(f.services.archive).toHaveBeenCalledWith("p1", tid(1));
    const del = screen.getByRole("button", { name: "Delete…" });
    fireEvent.click(del);
    await flush();
    expect(screen.getByRole("alertdialog", { name: `Delete ${tid(1)}` })).toHaveTextContent(
      "archive it instead",
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await flush();
    expect(del).toHaveFocus();
    fireEvent.click(del);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await flush();
    expect(f.services.delete).toHaveBeenCalledWith("p1", tid(1), f.first.sha256);
  });

  it("a task that is not there says so", async () => {
    const f = fakeTasks(tasksSummary(tasksOf("todo")));
    f.tasks.getState().track("p1");
    await act(async () => {
      await f.tasks.getState().start();
    });
    render(<TaskView projectId="p1" taskId={tid(9)} tasks={f.tasks} />);
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent(`${tid(9)} is not in tasks/`);
  });
});
