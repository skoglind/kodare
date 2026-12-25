import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDecisionDrafts, type DraftsStore } from "../features/decisions";
import { taskEdits } from "../features/tasks";
import type { Draft } from "../ipc/types";
import { createDocumentsStore } from "../state/documentsStore";
import { createDraftKeeper, DRAFT_DELAY_MS } from "../state/drafts";
import { forgetFormTexts, formText, setFormText } from "../state/formTexts";
import { formSource } from "./formSource";

const answer = {
  mode: "answer" as const,
  values: {
    q1: {
      options: ["a"],
      other: false,
      otherText: "",
      text: "",
      comment: "half",
      commentOpen: true,
    },
  },
  note: "",
  expected: { decisionSha256: "h", activeVersion: null, activeSha256: null },
};
const edit = { origin: { title: "Old" }, fields: { title: "New" } };

const disk = new Map<string, Draft>();
function start() {
  const docs = createDocumentsStore(
    "p1",
    { fsReadFile: vi.fn(), fsWriteFile: vi.fn() },
    () => undefined,
  );
  const answers = createDecisionDrafts({ answer: vi.fn() });
  const keeper = createDraftKeeper({
    projectId: "p1",
    docs,
    forms: formSource("p1", answers, taskEdits),
    services: {
      write: async (_id, d) => void disk.set(d.key, d),
      list: async () => [...disk.values()],
      remove: async (_id, key) => void disk.delete(key),
    },
    enabled: true,
    notify: () => undefined,
  });
  const end = () => {
    keeper.dispose();
    forgetFormTexts("p1");
    taskEdits.getState().forget("p1");
  };
  return { answers, keeper, end };
}
const write = (answers: DraftsStore) => {
  answers.getState().restore("p1", { "DEC-1": answer });
  taskEdits.getState().restore("p1", { "TASK-1": edit });
  setFormText("p1", "new-task", "Buy mi");
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  disk.clear();
  vi.useRealTimers();
});

describe("half-written answers, tasks and comments", () => {
  it("come back after a crash, and their draft goes with the last of them", async () => {
    const before = start();
    write(before.answers);
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    before.end();
    expect(disk.size).toBe(1);

    const t = start();
    // Typed before the earlier texts were read.
    setFormText("p1", "comment:TASK-2", "now");
    await t.keeper.offer();
    expect(t.keeper.store.getState().recovery).toEqual([]);
    expect(t.answers.getState().keep("p1")).toEqual({ "DEC-1": answer });
    expect(taskEdits.getState().keep("p1")).toEqual({ "TASK-1": edit });
    expect(formText("p1", "new-task")).toBe("Buy mi");
    expect(formText("p1", "comment:TASK-2")).toBe("now");

    t.answers.getState().discard("p1", "DEC-1");
    taskEdits.getState().discard("p1", "TASK-1");
    setFormText("p1", "new-task", "");
    setFormText("p1", "comment:TASK-2", "");
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.size).toBe(0);
    t.end();
  });

  it("a close the user answered keeps only what it did not ask about", async () => {
    const t = start();
    write(t.answers);
    await t.keeper.discardWritten();
    t.end();
    expect([...disk.values()].map((d) => JSON.parse(d.text) as unknown)).toEqual([
      { texts: { "new-task": "Buy mi" } },
    ]);
  });

  it("drops what does not fit", () => {
    const answers = createDecisionDrafts({ answer: vi.fn() });
    const source = formSource("p1", answers, taskEdits);
    for (const bad of [
      "{",
      "[]",
      '{"texts":{"a":1},"answers":{"DEC-1":{"values":{}}},"tasks":{"T":{"base":"s","fields":{"assignee":"x","other":"y"}}}}',
    ])
      source.restore(bad);
    expect(source.read()).toBeNull();
  });
});
