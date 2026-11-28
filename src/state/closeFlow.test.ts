// T-M4-06 — the close questions (AC-M4-09, -10, -11, -12).
import { describe, expect, it, vi } from "vitest";
import type { Baseline, ClaudeState, FileContent, SessionStatus, WriteOutcome } from "../ipc/types";
import type { SaveOutcome } from "../terminal/claudeWorklog";
import type { SessionOwner } from "../terminal/statusPoller";
import { createCloseFlow, isRunningJob, type CloseFlowDeps } from "./closeFlow";
import { createKodareMdDrafts, isUnsaved, KODARE_MD_DRAFT_ID } from "./kodareMdDrafts";
import { createDocumentsStore, type DocumentsStoreApi } from "./documentsStore";

const base = (size: number): Baseline => ({ mtimeNs: "1", size, sha256: `h${size}` });
type Status = SessionStatus & SessionOwner;

interface Save {
  projectIds: string[];
  done: Promise<SaveOutcome[]>;
  stop(): void;
}

function setup(
  statuses: Status[] = [],
  claudeSave?: (ids: readonly string[]) => Promise<Save | null>,
  other?: CloseFlowDeps["other"],
  unsent?: CloseFlowDeps["unsent"],
) {
  const disk: Record<string, string> = { "a.txt": "one", "b.txt": "two" };
  let conflictOn: string | null = null;
  const ipc = {
    fsReadFile: vi.fn(async (_id: string, path: string): Promise<FileContent> => {
      if (!(path in disk)) throw { kind: "NotFound", message: `${path} not found` };
      return {
        kind: "text",
        text: disk[path]!,
        editable: true,
        baseline: base(disk[path]!.length),
      };
    }),
    fsWriteFile: vi.fn(
      async (_id: string, path: string, content: string): Promise<WriteOutcome> => {
        if (path === conflictOn) return { kind: "conflict", current: base(99) };
        disk[path] = content;
        return { kind: "saved", baseline: base(content.length) };
      },
    ),
  };
  const stores = new Map<string, DocumentsStoreApi>([
    ["p1", createDocumentsStore("p1", ipc, vi.fn())],
    ["p2", createDocumentsStore("p2", ipc, vi.fn())],
  ]);
  const show = vi.fn();
  const notify = vi.fn();
  const terminals = vi.fn(async (ids: readonly string[]) =>
    statuses.filter((s) => ids.includes(s.projectId)),
  );
  const flow = createCloseFlow({
    projects: () => [
      { id: "p1", name: "alpha" },
      { id: "p2", name: "beta" },
    ],
    documents: (id) => stores.get(id),
    show,
    terminals,
    notify,
    claudeSave,
    other,
    unsent,
  });
  const docs = (id: string) => stores.get(id)!;
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const question = () => flow.store.getState().question;
  const answer = (a: Parameters<ReturnType<typeof flow.store.getState>["answer"]>[0]) =>
    flow.store.getState().answer(a);
  return {
    flow,
    docs,
    disk,
    show,
    terminals,
    flush,
    question,
    answer,
    conflictOn: (p: string) => (conflictOn = p),
  };
}

const status = (projectId: string, role: "claude" | "personal", foreground: Status["foreground"]) =>
  ({
    sessionId: `${projectId}-${role}`,
    projectId,
    role,
    foreground,
    cwd: null,
    claude: null,
  }) as Status;

describe("close flow", () => {
  it("nothing unsaved, nothing running: no question; the terminals are still asked (their directories, AC-M4-12)", async () => {
    const t = setup([status("p1", "claude", "shell")]);
    const onAsk = vi.fn(async () => true);
    const onAnswered = vi.fn(async () => true);
    expect(await t.flow.confirm(["p1", "p2"], { window: true, onAsk, onAnswered })).toBe(true);
    // A window close is held while the terminals are checked, and given back since no question was needed (RV-09).
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(t.terminals).toHaveBeenCalledWith(["p1", "p2"]);
    expect(t.question()).toBeNull();
    // A project close with nothing to ask: no hold at all.
    const projectAsk = vi.fn(async () => true);
    expect(await t.flow.confirm(["p1"], { window: false, onAsk: projectAsk })).toBe(true);
    expect(projectAsk).not.toHaveBeenCalled();
  });

  it("a window close is held before the terminals' status is checked, so a slow check cannot time out (RV-09)", async () => {
    const t = setup();
    const order: string[] = [];
    let checked: (s: Status[]) => void = () => undefined;
    t.terminals.mockImplementation(() => {
      order.push("terminals");
      return new Promise<Status[]>((r) => (checked = r));
    });
    const onAsk = vi.fn(async () => void order.push("hold"));
    const onAnswered = vi.fn(async () => void order.push("release"));
    const closing = t.flow.confirm(["p1"], { window: true, onAsk, onAnswered });
    await t.flush();
    // The hold was taken before the check started, and is kept while it is slow.
    expect(order).toEqual(["hold", "terminals"]);
    expect(onAnswered).not.toHaveBeenCalled();
    checked([status("p1", "personal", "other")]);
    await t.flush();
    expect(t.question()).toMatchObject({ kind: "jobs" });
    expect(onAsk).toHaveBeenCalledTimes(1); // not asked for again for the question
    t.answer("close");
    expect(await closing).toBe(true);
    expect(order).toEqual(["hold", "terminals", "release"]);
  });

  it("one question lists the unsaved documents of every project, untitled included; Cancel keeps everything (AC-M4-09)", async () => {
    const t = setup();
    t.docs("p1").getState().open("a.txt");
    await t.flush();
    t.docs("p1").getState().edit("a.txt", "one!");
    t.docs("p2").getState().newUntitled();
    const untitled = t.docs("p2").getState().docs[0]!.id;
    t.docs("p2").getState().edit(untitled, "new text");
    const onAsk = vi.fn(async () => true);
    const closing = t.flow.confirm(["p1", "p2"], { window: true, onAsk });
    await t.flush();
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(t.question()).toEqual({
      kind: "unsaved",
      window: true,
      items: [
        { projectId: "p1", project: "alpha", id: "a.txt", title: "a.txt" },
        { projectId: "p2", project: "beta", id: untitled, title: expect.any(String) },
      ],
    });
    t.answer("cancel");
    expect(await closing).toBe(false);
    expect(t.docs("p1").getState().docs[0]!.text).toBe("one!");
    expect(t.disk["a.txt"]).toBe("one");
  });

  it("a tab whose file was deleted on disk is asked about; Save all writes it again (F-M4-R-07)", async () => {
    const t = setup();
    t.docs("p1").getState().open("a.txt");
    await t.flush();
    delete t.disk["a.txt"];
    t.docs("p1").getState().checkDisk(["a.txt"]);
    await t.flush();
    expect(t.docs("p1").getState().docs[0]!.sync).toEqual({ kind: "deleted" });
    const closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    expect(t.question()).toMatchObject({
      kind: "unsaved",
      items: [{ id: "a.txt", title: "a.txt (deleted on disk)" }],
    });
    t.answer("save");
    expect(await closing).toBe(true);
    expect(t.disk["a.txt"]).toBe("one");
  });

  it("Save all saves files and opens the save dialog for each untitled document (AC-M4-09)", async () => {
    const t = setup();
    t.docs("p1").getState().open("a.txt");
    await t.flush();
    t.docs("p1").getState().edit("a.txt", "one!");
    t.docs("p1").getState().newUntitled();
    const untitled = t.docs("p1").getState().docs[1]!.id;
    t.docs("p1").getState().edit(untitled, "fresh");
    const closing = t.flow.confirm(["p1"], { window: true });
    await t.flush();
    t.answer("save");
    await t.flush();
    expect(t.disk["a.txt"]).toBe("one!");
    // The untitled one: shown, its save dialog open.
    expect(t.show).toHaveBeenCalledWith("p1", untitled);
    expect(t.docs("p1").getState().saveAs).toBe(untitled);
    expect(await t.docs("p1").getState().saveUntitledAs(untitled, "fresh.txt")).toBe("saved");
    expect(await closing).toBe(true);
    expect(t.disk["fresh.txt"]).toBe("fresh");
  });

  it("a save dialog cancelled, or a save that fails, keeps everything open", async () => {
    const t = setup();
    t.docs("p1").getState().newUntitled();
    const untitled = t.docs("p1").getState().docs[0]!.id;
    t.docs("p1").getState().edit(untitled, "fresh");
    let closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    t.answer("save");
    await t.flush();
    t.docs("p1").getState().cancelSaveAs();
    expect(await closing).toBe(false);
    // A conflict on save: shown, not closed.
    t.docs("p2").getState().open("b.txt");
    await t.flush();
    t.docs("p2").getState().edit("b.txt", "mine");
    t.conflictOn("b.txt");
    closing = t.flow.confirm(["p2"], { window: false });
    await t.flush();
    t.answer("save");
    expect(await closing).toBe(false);
    expect(t.show).toHaveBeenCalledWith("p2", "b.txt");
  });

  it("an edited KODARE.md text in Settings is unsaved work: listed, Cancel keeps it, Save all writes it, a conflict keeps everything open (RV-03)", async () => {
    const disk: Record<string, string> = { p1: "rules" };
    let conflict = false;
    const drafts = createKodareMdDrafts({
      read: async (id) =>
        id in disk ? { text: disk[id]!, baseline: base(disk[id]!.length) } : null,
      write: async (id, text) => {
        if (conflict) return { kind: "conflict", current: base(99) };
        disk[id] = text;
        return { kind: "saved", baseline: base(text.length) };
      },
    });
    const shown = vi.fn();
    const t = setup([], undefined, (projectId) =>
      isUnsaved(drafts.getState().byProject[projectId])
        ? [
            {
              id: KODARE_MD_DRAFT_ID,
              title: "KODARE.md (Settings)",
              save: () => drafts.getState().save(projectId),
              show: () => shown(projectId),
            },
          ]
        : [],
    );
    drafts.getState().load("p1");
    await t.flush();
    // Read, not edited: nothing to ask.
    expect(await t.flow.confirm(["p1"], { window: false })).toBe(true);
    drafts.getState().edit("p1", "rules 2");
    let closing = t.flow.confirm(["p1", "p2"], { window: true });
    await t.flush();
    expect(t.question()).toEqual({
      kind: "unsaved",
      window: true,
      items: [
        {
          projectId: "p1",
          project: "alpha",
          id: KODARE_MD_DRAFT_ID,
          title: "KODARE.md (Settings)",
        },
      ],
    });
    t.answer("cancel");
    expect(await closing).toBe(false);
    expect(drafts.getState().byProject.p1).toMatchObject({ draft: "rules 2" });
    // A conflict: not written, shown, nothing closes; the text stays.
    conflict = true;
    closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    t.answer("save");
    expect(await closing).toBe(false);
    expect(shown).toHaveBeenCalledWith("p1");
    expect(disk.p1).toBe("rules");
    expect(drafts.getState().byProject.p1).toMatchObject({
      draft: "rules 2",
      note: { error: true },
    });
    // Save all writes it and the close goes on.
    conflict = false;
    closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    t.answer("save");
    expect(await closing).toBe(true);
    expect(disk.p1).toBe("rules 2");
    // Discard goes on without writing.
    drafts.getState().edit("p1", "rules 3");
    closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    t.answer("discard");
    expect(await closing).toBe(true);
    expect(disk.p1).toBe("rules 2");
  });

  it("running jobs: Claude Code anywhere counts, an idle shell does not; Cancel keeps them, Close anyway goes ahead (AC-M4-10, -11)", async () => {
    const t = setup([
      status("p1", "claude", "claude"),
      status("p1", "personal", "shell"),
      status("p2", "personal", "other"),
    ]);
    let closing = t.flow.confirm(["p1", "p2"], { window: true });
    await t.flush();
    expect(t.question()).toEqual({
      kind: "jobs",
      window: true,
      items: [
        { projectId: "p1", project: "alpha", role: "claude", claude: true },
        { projectId: "p2", project: "beta", role: "personal", claude: false },
      ],
    });
    t.answer("cancel");
    expect(await closing).toBe(false);
    closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    expect(t.question()?.items).toHaveLength(1);
    t.answer("close");
    expect(await closing).toBe(true);
  });

  it("Claude Code's hooks (T-HOOK-02, J5): idle at its prompt is no running job; busy, asking, unknown, background tasks or no hooks are", async () => {
    const hooked = (state: ClaudeState, detail: string | null = null): Status => ({
      ...status("p1", "claude", "claude"),
      claude: {
        state,
        event: "Stop",
        detail,
        sessionId: "s",
        backgroundTasks: null,
        at: 1,
        usage: null,
      },
    });
    expect(isRunningJob("claude", hooked("idle").claude)).toBe(false);
    for (const s of [
      hooked("busy"),
      hooked("asking"),
      hooked("unknown"),
      hooked("ended"),
      hooked("idle", "background"),
      status("p1", "claude", "claude"),
    ])
      expect(isRunningJob(s.foreground, s.claude), JSON.stringify(s.claude)).toBe(true);
    // Another program counts whatever the hooks said before; a shell never.
    expect(isRunningJob("other", hooked("idle").claude)).toBe(true);
    expect(isRunningJob("shell", hooked("busy").claude)).toBe(false);

    // Idle: no question at all.
    const idle = setup([hooked("idle"), status("p1", "personal", "shell")]);
    expect(await idle.flow.confirm(["p1"], { window: false })).toBe(true);
    expect(idle.question()).toBeNull();
    // Busy, and unknown after an interrupt: asked as before.
    for (const state of ["busy", "unknown"] as const) {
      const t = setup([hooked(state)]);
      const closing = t.flow.confirm(["p1"], { window: false });
      await t.flush();
      expect(t.question()).toEqual({
        kind: "jobs",
        window: false,
        items: [{ projectId: "p1", project: "alpha", role: "claude", claude: true }],
      });
      t.answer("cancel");
      expect(await closing).toBe(false);
    }
  });

  it("an idle Claude Code with unsent text in its prompt is listed as such; without it, no question (PR-B-13)", async () => {
    const idle: Status = {
      ...status("p1", "claude", "claude"),
      claude: {
        state: "idle",
        event: "Stop",
        detail: null,
        sessionId: "s",
        backgroundTasks: null,
        at: 1,
        usage: null,
      },
    };
    const dirty = new Set(["p1-claude"]);
    const unsent = vi.fn((sessionId: string) => dirty.has(sessionId));
    const t = setup([idle, status("p1", "personal", "shell")], undefined, undefined, unsent);
    let closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    expect(t.question()).toEqual({
      kind: "jobs",
      window: false,
      items: [{ projectId: "p1", project: "alpha", role: "claude", claude: true, unsent: true }],
    });
    // Only the idle Claude Code is asked about: a shell has no prompt of Claude's.
    expect(unsent).toHaveBeenCalledTimes(1);
    t.answer("cancel");
    expect(await closing).toBe(false);
    // Sent (or cleared): the close goes ahead without a question.
    dirty.clear();
    closing = t.flow.confirm(["p1"], { window: false });
    expect(await closing).toBe(true);
    expect(t.question()).toBeNull();
    // A busy Claude Code is listed as running, not for its prompt.
    dirty.add("p1-claude");
    const busy = setup(
      [{ ...idle, claude: { ...idle.claude!, state: "busy" } }],
      undefined,
      undefined,
      unsent,
    );
    closing = busy.flow.confirm(["p1"], { window: false });
    await busy.flush();
    expect(busy.question()?.items).toEqual([
      { projectId: "p1", project: "alpha", role: "claude", claude: true },
    ]);
    busy.answer("close");
    expect(await closing).toBe(true);
  });

  it("Discard goes on to the running jobs; the window's hold is asked once for both questions", async () => {
    const t = setup([status("p1", "personal", "other")]);
    t.docs("p1").getState().open("a.txt");
    await t.flush();
    t.docs("p1").getState().edit("a.txt", "x");
    const onAsk = vi.fn(async () => true);
    const closing = t.flow.confirm(["p1"], { window: true, onAsk });
    await t.flush();
    t.answer("discard");
    await t.flush();
    expect(t.question()?.kind).toBe("jobs");
    t.answer("close");
    expect(await closing).toBe(true);
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(t.disk["a.txt"]).toBe("one");
  });

  it("a second close while one is being asked about resolves false at once", async () => {
    const t = setup([status("p1", "personal", "other")]);
    const first = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    expect(await t.flow.confirm(["p1", "p2"], { window: true })).toBe(false);
    t.answer("close");
    expect(await first).toBe(true);
  });

  it("while Save all runs the question stays, busy; a document that became unsaved meanwhile is asked about (F-T-M4-06-01)", async () => {
    const t = setup();
    t.docs("p1").getState().open("a.txt");
    t.docs("p1").getState().open("b.txt");
    await t.flush();
    t.docs("p1").getState().edit("a.txt", "one!");
    const closing = t.flow.confirm(["p1"], { window: true });
    await t.flush();
    t.answer("save");
    expect(t.flow.store.getState()).toMatchObject({ busy: true, question: { kind: "unsaved" } });
    t.answer("cancel"); // ignored while busy
    t.docs("p1").getState().edit("b.txt", "two!"); // typed somehow meanwhile
    await t.flush();
    expect(t.question()).toMatchObject({ kind: "unsaved", items: [{ id: "b.txt" }] });
    expect(t.flow.store.getState().busy).toBe(false);
    t.answer("discard");
    expect(await closing).toBe(true);
    expect(t.disk["a.txt"]).toBe("one!");
  });

  it("keystrokes a view has not handed over are in the list (F-T-M4-06-08)", async () => {
    const t = setup();
    t.docs("p1").getState().open("a.txt");
    await t.flush();
    t.docs("p1")
      .getState()
      .setFlusher("u1", () => t.docs("p1").getState().edit("a.txt", "typed"));
    const closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    expect(t.question()).toMatchObject({ kind: "unsaved", items: [{ id: "a.txt" }] });
    t.answer("cancel");
    expect(await closing).toBe(false);
  });

  it("terminals that cannot be checked are asked about anyway (F-T-M4-06-06)", async () => {
    const t = setup();
    t.terminals.mockRejectedValueOnce({ kind: "Invalid", message: "too many terminals" });
    const onAnswered = vi.fn(async () => true);
    let closing = t.flow.confirm(["p1"], { window: true, onAnswered });
    await t.flush();
    expect(t.question()).toEqual({
      kind: "jobs",
      window: true,
      items: [],
      unknown: "too many terminals",
    });
    t.answer("cancel");
    expect(await closing).toBe(false);
    expect(onAnswered).not.toHaveBeenCalled();
    t.terminals.mockRejectedValueOnce(new Error("gone"));
    closing = t.flow.confirm(["p1"], { window: true, onAnswered });
    await t.flush();
    t.answer("close");
    expect(await closing).toBe(true);
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it("a save already running is waited for, not taken for a failure (F-T-M4-06-03)", async () => {
    const t = setup();
    t.docs("p1").getState().open("a.txt");
    await t.flush();
    t.docs("p1").getState().edit("a.txt", "one!");
    const ctrlS = t.docs("p1").getState().save("a.txt"); // running
    const closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    t.answer("save");
    await ctrlS;
    expect(await closing).toBe(true);
    expect(t.disk["a.txt"]).toBe("one!");
  });

  describe("Claude's status after the questions (T-M4-15, T-SAFE-01, AC-M4-23, -26, -27)", () => {
    const saving = () => {
      let finish: (o: SaveOutcome[]) => void = () => undefined;
      const stop = vi.fn();
      const save: Save = {
        projectIds: ["p1"],
        done: new Promise<SaveOutcome[]>((r) => (finish = r)),
        stop,
      };
      return {
        save,
        finish: (state: SaveOutcome["state"] = "saved", reason?: string) =>
          finish([{ projectId: "p1", state, reason }]),
        stop,
      };
    };

    it("asks every question first; only after Close anyway is Claude asked to save, and nothing is asked after the save", async () => {
      const s = saving();
      const claudeSave = vi.fn(async () => s.save);
      const t = setup([status("p1", "claude", "claude")], claudeSave);
      t.docs("p1").getState().open("a.txt");
      await t.flush();
      t.docs("p1").getState().edit("a.txt", "x");
      const onAsk = vi.fn(async () => true);
      const onAnswered = vi.fn(async () => true);
      const result = t.flow.confirm(["p1"], { window: false, onAsk, onAnswered });
      await t.flush();
      expect(t.question()?.kind).toBe("unsaved");
      t.answer("discard");
      await t.flush();
      // Claude Code is still listed as a running job: whether it is idle cannot be told safely.
      expect(t.question()).toMatchObject({
        kind: "jobs",
        items: [{ projectId: "p1", role: "claude", claude: true }],
      });
      expect(claudeSave).not.toHaveBeenCalled();
      t.answer("close");
      await t.flush();
      expect(claudeSave).toHaveBeenCalledWith(["p1"]);
      expect(t.question()).toEqual({
        kind: "saving",
        window: false,
        items: [{ projectId: "p1", project: "alpha" }],
      });
      expect(onAnswered).not.toHaveBeenCalled(); // the backend's timeout waits for the save too
      s.finish("saved");
      expect(await result).toBe(true);
      // Saved: no "Close anyway" after the save; the terminal's end (SIGHUP) ends Claude Code.
      expect(t.question()).toBeNull();
      expect(s.stop).toHaveBeenCalled();
      expect(onAsk).toHaveBeenCalledTimes(1);
      expect(onAnswered).toHaveBeenCalledTimes(1);
    });

    it("Cancel at a question never asks Claude to save (S-B1)", async () => {
      const claudeSave = vi.fn(async () => saving().save);
      const t = setup([status("p1", "claude", "claude")], claudeSave);
      const result = t.flow.confirm(["p1"], { window: true });
      await t.flush();
      expect(t.question()?.kind).toBe("jobs");
      t.answer("cancel");
      expect(await result).toBe(false);
      expect(claudeSave).not.toHaveBeenCalled();
    });

    it("Cancel while Claude saves keeps everything open and stops the save: nothing more is typed (AC-M4-26)", async () => {
      const s = saving();
      const t = setup(
        [status("p1", "claude", "claude")],
        vi.fn(async () => s.save),
      );
      const result = t.flow.confirm(["p1"], { window: true });
      await t.flush();
      t.answer("close");
      await t.flush();
      expect(t.question()?.kind).toBe("saving");
      t.answer("cancel");
      expect(await result).toBe(false);
      expect(s.stop).toHaveBeenCalled();
      // A save that settles later changes nothing.
      s.finish("saved");
      await t.flush();
      expect(t.question()).toBeNull();
    });

    it("Close now skips the wait", async () => {
      const s = saving();
      const t = setup(
        [],
        vi.fn(async () => s.save),
      );
      const result = t.flow.confirm(["p1"], { window: true });
      await t.flush();
      expect(t.question()?.kind).toBe("saving");
      t.answer("close");
      expect(await result).toBe(true);
      expect(s.stop).toHaveBeenCalled();
    });

    it("a save that timed out is said; Cancel after it keeps everything open (AC-M4-27)", async () => {
      const s = saving();
      const t = setup(
        [],
        vi.fn(async () => s.save),
      );
      const result = t.flow.confirm(["p1"], { window: false });
      await t.flush();
      s.finish("timeout");
      await t.flush();
      expect(t.question()).toEqual({
        kind: "saving",
        window: false,
        items: [{ projectId: "p1", project: "alpha", outcome: "timeout", reason: undefined }],
      });
      expect(s.stop).toHaveBeenCalled();
      t.answer("cancel");
      expect(await result).toBe(false);
    });

    it("a save that could not be asked says why; Close now goes on (AC-M4-27)", async () => {
      const s = saving();
      const t = setup(
        [],
        vi.fn(async () => s.save),
      );
      const result = t.flow.confirm(["p1"], { window: true });
      await t.flush();
      s.finish("notAsked", "Your unsent text is in Claude Code's prompt");
      await t.flush();
      expect(t.question()).toMatchObject({
        kind: "saving",
        items: [
          {
            projectId: "p1",
            outcome: "notAsked",
            reason: "Your unsent text is in Claude Code's prompt",
          },
        ],
      });
      t.answer("close");
      expect(await result).toBe(true);
    });

    it("without Claude Code running nothing is asked; a failed save step does not stop the close", async () => {
      const t = setup(
        [],
        vi.fn(async () => null),
      );
      expect(await t.flow.confirm(["p1"], { window: true })).toBe(true);
      const u = setup(
        [],
        vi.fn(async () => Promise.reject(new Error("x"))),
      );
      expect(await u.flow.confirm(["p1"], { window: true })).toBe(true);
    });

    it("a slow window hold never shows the question after the save ended (F-T-M4-15-05)", async () => {
      const s = saving();
      const t = setup(
        [],
        vi.fn(async () => s.save),
      );
      let held: () => void = () => undefined;
      const onAsk = vi.fn(() => new Promise<void>((r) => (held = r)));
      const result = t.flow.confirm(["p1"], { window: true, onAsk });
      await t.flush();
      s.finish(); // saved while the hold is still being asked for
      held();
      expect(await result).toBe(true);
      expect(t.question()).toBeNull();
    });
  });
});
