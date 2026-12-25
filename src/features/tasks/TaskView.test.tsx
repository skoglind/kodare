import type { GiveLine } from "../../ui/integration/initDelivery";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TaskDetail } from "../../ipc/types";
import { fakeTasks, taskDetail, tasksOf, tasksSummary, tid } from "../../test/taskFixtures";
import { forgetFormTexts, formTextsOf } from "../../state/formTexts";

import { taskKey } from "./store";
import { createTaskEdits, type TaskEditsStore } from "./taskEdits";
import { TaskView } from "./TaskView";
import {
  allElements,
  HOSTILE_LINE,
  HOSTILE_MARKDOWN,
  watchHostileText,
} from "../../test/hostileText";

afterEach(() => forgetFormTexts("p1"));

const flush = () => act(async () => undefined);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const choice = (group: string, name: string) =>
  within(screen.getByRole("group", { name: group })).getByRole("button", { name });

const markdown = (name: string) => screen.getByRole("group", { name }).shadowRoot!;

const type = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });

async function show(
  detailOver: Partial<TaskDetail> = {},
  {
    edits = createTaskEdits(),
    ...links
  }: {
    edits?: TaskEditsStore;
    giveLine?: GiveLine;
    openUrl?(url: string): Promise<void>;
  } = {},
) {
  const entries = tasksOf("in_progress", "todo");
  entries[0] = { ...entries[0]!, labels: ["bug"] };
  const f = fakeTasks(tasksSummary(entries));
  const first = taskDetail(entries[0]!, {
    description: "Fix the **PATH** order.",
    doneWhen: "- [ ] tests\n- [x] docs",
    ...detailOver,
  });
  f.services.show.mockResolvedValue(first);
  f.tasks.getState().track("p1");
  await act(async () => {
    await f.tasks.getState().start();
  });
  const notify = vi.fn();
  const shown = render(
    <TaskView
      projectId="p1"
      taskId={tid(1)}
      tasks={f.tasks}
      edits={edits}
      links={{ notify, copy: vi.fn(), openTask: vi.fn(), ...links }}
    />,
  );
  await flush();
  return { ...f, ...shown, edits, first, notify };
}

describe("asking Claude Code to do a task", () => {
  const ask = () => screen.queryByRole("button", { name: "Ask Claude Code to do this" });

  it("one press gives it the task, once", async () => {
    const give = vi.fn(async () => "started" as const);
    await show({ status: "todo" }, { giveLine: give });
    await act(async () => fireEvent.click(ask()!));
    expect(give).toHaveBeenCalledExactlyOnceWith(
      "p1",
      expect.stringMatching(/^Do TASK-000001: .*`kodare-task start TASK-000001`.* tell me why/),
    );
    await act(async () => fireEvent.click(button("Asked")));
    expect(give).toHaveBeenCalledTimes(1);
  });
});

describe("reading a task", () => {
  it("hostile text stays text, wherever it stands in the task; a web link asks before it opens", async () => {
    const inert = watchHostileText();
    const openUrl = vi.fn(async () => undefined);
    await show(
      {
        title: HOSTILE_LINE,
        labels: [HOSTILE_LINE],
        description: `${HOSTILE_MARKDOWN}\n\n${HOSTILE_LINE}`,
        doneWhen: `- [ ] ${HOSTILE_LINE}\n\n${HOSTILE_MARKDOWN}`,
        sections: [{ heading: HOSTILE_LINE, text: HOSTILE_MARKDOWN }],
        status: "blocked",
        blockedReason: HOSTILE_LINE,
        refs: [HOSTILE_LINE],
        log: [{ at: null, by: HOSTILE_LINE, text: HOSTILE_LINE }],
      },
      { openUrl },
    );
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("<b onmouseover=");
    expect(markdown("Description").textContent).toContain("Remote image not loaded");
    inert();

    const site = allElements(markdown("Description")).find(
      (e) => e.textContent === "site" && e.matches("a"),
    );
    act(() => (site as HTMLElement).click());
    const ask = screen.getByRole("alertdialog", { name: "Open link" });
    expect(ask).toHaveTextContent("https://example.com/docs");
    expect(openUrl).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Open" }));
    expect(openUrl).toHaveBeenCalledExactlyOnceWith("https://example.com/docs");
  });
});

describe("what takes effect at once", () => {
  it("a box under Done when is ticked in the file, against the version shown", async () => {
    const f = await show();
    f.services.update.mockResolvedValue(f.first);
    fireEvent.click(markdown("Done when").querySelectorAll("input")[0]!);
    await flush();
    expect(f.services.update).toHaveBeenCalledWith("p1", tid(1), f.first.sha256, {
      doneWhen: "- [x] tests\n- [x] docs",
    });
  });
});

describe("reviewing", () => {
  const review = {
    status: "in_review" as const,
    log: [{ at: null, by: "claude", text: "Built; tests green." }],
  };

  const box = () => screen.queryByRole("textbox", { name: /What is left/ });
  const write = (text: string) => {
    fireEvent.click(button("Send back…"));
    fireEvent.change(box()!, { target: { value: text } });
  };

  it("begun words stay when the view goes and comes back", async () => {
    const f = await show(review);
    write("the tests are missing");
    f.unmount();
    await show(review);
    expect(box()).toHaveValue("the tests are missing");
  });

  it("begun words go when they are sent, or when another status is chosen instead", async () => {
    await show(review);
    write("sent");
    fireEvent.click(button("Send back"));
    await flush();
    expect(formTextsOf("p1")).toEqual({});
    cleanup();

    const f = await show(review);
    write("not needed");
    f.services.setStatus.mockResolvedValueOnce({ ...f.first, status: "done" });
    fireEvent.click(choice("Status", "Done"));
    await flush();
    expect(formTextsOf("p1")).toEqual({});
  });

  it("a refused Send back keeps the words", async () => {
    const f = await show(review);
    f.services.sendBack.mockRejectedValueOnce({ kind: "Io", message: "disk full" });
    write("more tests");
    fireEvent.click(button("Send back"));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save: disk full");
    expect(box()).toHaveValue("more tests");
  });
});

describe("editing", () => {
  const edit = async (over: Partial<TaskDetail> = {}) => {
    const f = await show(over);
    fireEvent.click(button("Edit"));
    return f;
  };

  it("a field that was changed in the file too shows both texts; Use this takes the file's, with Undo", async () => {
    const f = await edit();
    type("Description", "Mine");
    type("Labels", "bug, ui");
    expect(screen.queryByText("In the file now:")).toBeNull();
    const theirs = { ...f.first, description: "Claude's text", sha256: "sha-new", revision: 2 };
    f.services.update.mockResolvedValue(theirs);
    await act(async () => void f.tasks.getState().update("p1", tid(1), "sha", {}));
    const both = screen.getByRole("group", { name: "Description in the file" });
    expect(both).toHaveTextContent("Claude's text");
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("Mine");
    expect(screen.queryByRole("group", { name: "Labels in the file" })).toBeNull();
    fireEvent.click(within(both).getByRole("button", { name: "Use this: the file's Description" }));
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("Claude's text");
    expect(screen.queryByRole("group", { name: "Description in the file" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Labels" })).toHaveValue("bug, ui");
    act(() => f.notify.mock.calls.at(-1)![2]!.run());
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("Mine");
  });

  it("Esc does not throw changes away; Discard changes can be undone", async () => {
    const f = await edit();
    type("Labels", "bug, ui");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Labels" }), { key: "Escape" });
    expect(screen.getByRole("textbox", { name: "Labels" })).toHaveValue("bug, ui");
    fireEvent.click(button("Discard changes"));
    expect(f.edits.getState().edits).toEqual({});
    expect(screen.queryByRole("textbox", { name: "Labels" })).toBeNull();
    act(() => f.notify.mock.calls.at(-1)![2]!.run());
    expect(screen.getByRole("textbox", { name: "Labels" })).toHaveValue("bug, ui");
  });

  it("Ctrl+S saves; a refusal is shown and the edit kept", async () => {
    const f = await edit();
    f.services.update.mockRejectedValueOnce({ kind: "Changed", message: "the file changed" });
    type("Title", "New");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Title" }), { key: "s", ctrlKey: true });
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save: the file changed");
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("New");
  });

  it("changes that are not saved are shown as such when the task is opened again", async () => {
    const f = await edit();
    type("Title", "Mine");
    f.unmount();
    render(<TaskView projectId="p1" taskId={tid(1)} tasks={f.tasks} edits={f.edits} />);
    await flush();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Mine");
  });

  it("follows the task live: a change by Claude shows, the edit stays", async () => {
    const f = await edit();
    type("Title", "Mine");
    f.services.show.mockResolvedValue({
      ...f.first,
      sha256: "sha-2",
      revision: 2,
      description: "Claude's text",
    });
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
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("Claude's text");
  });

  it("words typed while a save runs stay", async () => {
    const f = await edit();
    let answer!: (d: TaskDetail) => void;
    f.services.update.mockImplementationOnce(
      () => new Promise<TaskDetail>((resolve) => (answer = resolve)),
    );
    type("Title", "Keep PATH");
    fireEvent.click(button("Save"));
    await flush();
    type("Title", "Keep PATH now");
    await act(async () =>
      answer({ ...f.first, title: "Keep PATH", sha256: "sha-new", revision: 2 }),
    );
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Keep PATH now");
    expect(f.edits.getState().edits[taskKey("p1", tid(1))]).toMatchObject({
      fields: { title: "Keep PATH now" },
    });
  });
});

describe("the comment box", () => {
  it("words typed while it is sent stay", async () => {
    const f = await show();
    let answer!: (d: TaskDetail) => void;
    f.services.comment.mockImplementationOnce(
      () => new Promise<TaskDetail>((resolve) => (answer = resolve)),
    );
    const box = screen.getByRole("textbox", { name: "Comment" });
    fireEvent.change(box, { target: { value: "first" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    await flush();
    fireEvent.change(box, { target: { value: "first and more" } });
    await act(async () => answer(f.first));
    expect(box).toHaveValue("first and more");
  });
});
