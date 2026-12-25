// What a close asks about besides the documents: each kind, of the closing project only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDecisionDrafts } from "./features/decisions";
import { taskEdits } from "./features/tasks";
import { forgetFormTexts } from "./state/formTexts";
import { detailOf, storeWith } from "./test/decisionFixtures";
import { flush } from "./test/flush";
import { fakeTasks, taskDetail, taskEntry, tasksSummary, tid } from "./test/taskFixtures";
import { fieldDrafts, setFieldDraft, type FieldDraft } from "./ui/settings/fieldDrafts";
import { createUnsavedWork } from "./unsavedWork";

const IDS = ["p1", "p2"];

async function everyKind() {
  const t = fakeTasks(tasksSummary([taskEntry({ id: tid(1), title: "Shown" })]));
  for (const id of IDS) {
    t.tasks.getState().track(id);
    taskEdits
      .getState()
      .change(id, taskDetail(taskEntry({ id: tid(1), title: "Shown" })), { title: `of ${id}` });
  }
  await t.tasks.getState().start();
  const answers = createDecisionDrafts({ answer: vi.fn() });
  const decision = detailOf();
  const commit = vi.fn(async (_projectId: string) => true);
  for (const id of IDS) {
    answers.getState().start(id, decision, "answer");
    const field = { projectId: id, tab: "global", label: `Font of ${id}`, focus: () => {} };
    setFieldDraft(id, { ...field, commit: () => commit(id) } as FieldDraft);
  }
  await flush();
  const show = vi.fn();
  const openFile = vi.fn();
  const showTasks = vi.fn();
  const notify = vi.fn();
  const ipc = { inboxOpen: vi.fn(async () => {}), tasksWindowOpen: vi.fn(async () => {}) };
  const { itemsOf } = createUnsavedWork({
    ipc,
    decisions: storeWith([decision]).store,
    answers,
    tasks: t.tasks,
    windowsLink: {
      drafts: (projectId) => [{ projectId, decisionId: "DEC-000009", title: `of ${projectId}` }],
      taskEdits: (projectId) => [{ projectId, taskId: tid(projectId === "p1" ? 7 : 8) }],
    },
    show,
    openFile,
    showTasks,
    notify,
  });
  const item = (start: string) => itemsOf("p2").find((i) => i.id.startsWith(start))!;
  return { t, itemsOf, item, show, openFile, showTasks, notify, ipc, commit, decision };
}

beforeEach(() => fieldDrafts.setState({ drafts: {} }));
afterEach(() => {
  IDS.forEach(forgetFormTexts);
  taskEdits.setState({ edits: {} });
  fieldDrafts.setState({ drafts: {} });
});

describe("unsaved work besides the documents", () => {
  it("names every kind, of the project asked for only", async () => {
    const { itemsOf, decision } = await everyKind();
    const expected = (id: string, n: number) => [
      `${tid(1)} · Shown (task)`,
      `${tid(n)} (task, not saved, Tasks window)`,
      expect.stringContaining(`Answer to ${decision.decision!.id}`),
      `Answer to DEC-000009 · of ${id} (not saved, Decision Inbox window)`,
      `Font of ${id} (Settings, not saved)`,
    ];
    expect(itemsOf("p1").map((i) => i.title)).toEqual(expected("p1", 7));
    expect(itemsOf("p2").map((i) => i.title)).toEqual(expected("p2", 8));
    expect(itemsOf("p3").map((i) => i.id)).toEqual([
      `tasks-window-edits:${tid(8)}`,
      "inbox-answer:DEC-000009",
    ]);
  });

  it("Save all saves a task's edits and a settings field in their own project", async () => {
    const { t, item, commit } = await everyKind();
    t.services.update.mockResolvedValue({ ...taskDetail(taskEntry({ id: tid(1) })), sha256: "n" });
    expect(await item("task-edits:").save()).toBe(true);
    expect(t.services.update.mock.calls.map(([id, task, , f]) => [id, task, f.title])).toEqual([
      ["p2", tid(1), "of p2"],
    ]);
    expect(await item("settings-field:").save()).toBe(true);
    expect(commit.mock.calls).toEqual([["p2"]]);
  });

  it("what cannot be saved stops the close and says why", async () => {
    const { t, item, notify } = await everyKind();
    t.services.update.mockRejectedValue({ kind: "Io", message: "disk full" });
    for (const [kind, why] of [
      ["task-edits:", "was not saved: disk full"],
      ["tasks-window-edits:", "in the Tasks window"],
      ["inbox-answer:", "in the Decision Inbox window"],
      ["decision-answer:", "in its decision tab"],
    ] as const) {
      expect(await item(kind).save(), kind).toBe(false);
      expect(notify, kind).toHaveBeenLastCalledWith(expect.stringContaining(why));
    }
  });
});
