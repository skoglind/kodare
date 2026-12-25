import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as D from "./state/documents";
import type { EffectiveSettings, MainWindowEvent } from "./ipc/types";
import { opened } from "./test/fixtures";
import { openProject, SETTINGS, startKodare, textFile } from "./test/bootstrapIpc";

vi.mock("./features/claude/ClaudeWidget", async (original) => {
  const real = await original<typeof import("./features/claude/ClaudeWidget")>();
  return { ...real, claudeWidget: vi.fn(real.claudeWidget) };
});

const DRAFTS_OFF: EffectiveSettings = { ...SETTINGS, documents: { keepDrafts: false } };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("bootstrap watching", () => {
  /** A changed set is sent after a moment. */
  const sent = () => vi.advanceTimersByTimeAsync(150);

  it("a file read before its watch began is checked against the disk once the watch is there, and only then", async () => {
    let disk = "first\n";
    let resolveWatch: (n: number) => void = () => undefined;
    const fsReadFile = vi.fn(async () => ({
      ...textFile(disk),
      baseline: { mtimeNs: String(disk.length), size: disk.length, sha256: disk },
    }));
    const watchSet = vi.fn(() => new Promise<number>((r) => (resolveWatch = r)));
    const { docs } = await openProject({ watchSet, fsReadFile });
    await sent();
    resolveWatch(0);
    await vi.advanceTimersByTimeAsync(0);
    docs().getState().open("deep/a.txt");
    await vi.advanceTimersByTimeAsync(0);
    expect(D.currentText(docs().getState().docs[0]!)).toBe("first\n");
    // Written after the read, before the watch: no event will come for it.
    disk = "second\n";
    await sent();
    expect(watchSet).toHaveBeenLastCalledWith("p1", [""], ["deep/a.txt"]);
    const reads = fsReadFile.mock.calls.length;
    resolveWatch(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(fsReadFile.mock.calls.length).toBe(reads + 1);
    expect(D.currentText(docs().getState().docs[0]!)).toBe("second\n");
  });
});

describe("window close questions", () => {
  /** One project with one document, changed and not saved. */
  const edited = async (settings = SETTINGS) => {
    const t = await openProject({}, { settings });
    t.docs().getState().open("a.md");
    await vi.advanceTimersByTimeAsync(0);
    t.docs().getState().edit("a.md", "changed");
    const flow = t.app.closeFlow.store;
    return { ...t, question: () => flow.getState().question, answer: flow.getState().answer };
  };
  const before = (calls: string[], first: string, then: string) => {
    expect(calls).toContain(first);
    expect(calls.lastIndexOf(first)).toBeLessThan(calls.lastIndexOf(then));
  };

  it("with drafts off and unsaved documents the close is held while asking; Cancel keeps the window, Discard closes", async () => {
    const { calls, close, docs, question, answer } = await edited(DRAFTS_OFF);
    close();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toContain("hold");
    expect(question()?.kind).toBe("unsaved");
    answer("cancel");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toContain("cancel");
    expect(calls).not.toContain("closeReady");
    expect(docs().getState().docs[0]!.text).toBe("changed");
    close();
    await vi.advanceTimersByTimeAsync(0);
    answer("discard");
    await vi.runAllTimersAsync();
    expect(calls.at(-1)).toBe("closeReady");
    before(calls, "hold", "release");
    before(calls, "release", "closeReady");
  });

  it("a session end (logout, shutdown, SIGTERM) asks nothing, flushes the state and with drafts off counts what is lost", async () => {
    const { calls, ipc, sessionEnd, question } = await edited(DRAFTS_OFF);
    calls.length = 0;
    sessionEnd();
    await vi.runAllTimersAsync();
    expect(question()).toBeNull();
    expect(calls).not.toContain("hold");
    expect(calls).toContain("projectSave");
    expect(calls.at(-1)).toBe("closeReady");
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    before(calls, "lost 1", "closeReady");
  });

  it.each(["sessionEnd", "close"] as const)(
    "with drafts on, %s asks nothing: the unsaved text is written as a draft first, and left",
    async (end) => {
      const { [end]: leave, calls, ipc, question } = await edited();
      expect(ipc.draftsList).toHaveBeenCalledWith("p1");
      calls.length = 0;
      leave();
      await vi.runAllTimersAsync();
      expect(question()).toBeNull();
      before(calls, "draft file:project:a.md", "closeReady");
      expect(vi.mocked(ipc.draftsWrite).mock.calls[0]![1]).toMatchObject({ text: "changed" });
      expect(calls).not.toContain("draft gone file:project:a.md");
      expect(ipc.runUnsavedLost).not.toHaveBeenCalled();
    },
  );

  it("closing a project still asks; without saving, its drafts are deleted", async () => {
    const { app, calls, question, answer } = await edited();
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toContain("draft file:project:a.md");
    const closing = app.services.confirmCloseProject!("p1");
    await vi.advanceTimersByTimeAsync(0);
    expect(question()?.kind).toBe("unsaved");
    answer("discard");
    await vi.runAllTimersAsync();
    expect(await closing).toBe(true);
    expect(calls).toContain("draft gone file:project:a.md");
  });

  it("the answers and tasks unsaved in their own windows are asked about: a project's own, for Kodare all", async () => {
    let toMain: (e: MainWindowEvent) => void = () => undefined;
    let n = 0;
    const { app, ipc, close } = await openProject({
      projectOpen: async (path: string) => opened(`p${++n}`, path),
      mainWindowListen: async (on: typeof toMain) => void (toMain = on),
    });
    await app.store.getState().open("/q");
    const draft = (projectId: string, decisionId: string) => ({ projectId, decisionId, title: "" });
    toMain({ kind: "drafts", drafts: [draft("p1", "DEC-000001"), draft("p2", "DEC-000002")] });
    toMain({
      kind: "taskEdits",
      edits: [
        { projectId: "p1", taskId: "TASK-000001" },
        { projectId: "p2", taskId: "TASK-000002" },
      ],
    });
    const asked = async () => {
      await vi.advanceTimersByTimeAsync(0);
      const question = app.closeFlow.store.getState().question;
      app.closeFlow.store.getState().answer("cancel");
      await vi.advanceTimersByTimeAsync(0);
      return question?.kind === "unsaved" && question.items.map((i) => `${i.projectId} ${i.id}`);
    };
    const own = (id: string, n: number) => [
      `${id} tasks-window-edits:TASK-00000${n}`,
      `${id} inbox-answer:DEC-00000${n}`,
    ];
    void app.services.confirmCloseProject!("p2");
    expect(await asked()).toEqual(own("p2", 2));
    close();
    expect(await asked()).toEqual([...own("p1", 1), ...own("p2", 2)]);

    // What they have written as drafts is not asked about when Kodare closes.
    vi.mocked(ipc.sideWindowsKeep).mockImplementation(async (id) =>
      id === "p1" ? ["decisions", "tasks"] : ["tasks"],
    );
    close();
    expect(await asked()).toEqual(["p2 inbox-answer:DEC-000002"]);
    const closing = app.services.confirmCloseProject!("p2");
    await vi.advanceTimersByTimeAsync(0);
    expect(ipc.sideWindowsKeep).not.toHaveBeenCalledWith("p2", true);
    app.closeFlow.store.getState().answer("discard");
    await vi.runAllTimersAsync();
    expect(await closing).toBe(true);
    expect(ipc.sideWindowsKeep).toHaveBeenLastCalledWith("p2", true);
  });

  it("a setting read as off keeps the drafts on disk", async () => {
    const { app, calls } = await startKodare();
    app.globalSettings.setState({ settings: DRAFTS_OFF });
    await vi.runAllTimersAsync();
    expect(calls).not.toContain("drafts cleared");
  });
});
