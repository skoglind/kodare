import { describe, expect, it, vi } from "vitest";
import type {
  AgentId,
  ClaudeStatus,
  FormWindow,
  OnClose,
  SaveOutcome,
  SessionStatus,
} from "../ipc/types";
import type { SessionOwner } from "../terminal/statusPoller";
import { agentInfo } from "./agents";
import { createCloseFlow, isRunningJob, type ClaudeSave, type CloseFlowDeps } from "./closeFlow";
import { createDocumentsStore, type DocumentsStoreApi } from "./documentsStore";
import { fakeDisk } from "../test/fakeDisk";
import { claudeStatus } from "../test/fixtures";
import { flush } from "../test/flush";
import { onlyCodex } from "../test/onlyCodex";

type Status = SessionStatus & SessionOwner;

function setup(
  statuses: Status[] = [],
  deps: Pick<CloseFlowDeps, "claudeSave" | "other" | "unsent" | "keep" | "goOn"> = {},
) {
  const { disk, ...ipc } = fakeDisk({ "a.txt": "one", "b.txt": "two" });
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
    ...deps,
  });
  const docs = (id: string) => stores.get(id)!;
  const question = () => flow.store.getState().question;
  const answer = (a: Parameters<ReturnType<typeof flow.store.getState>["answer"]>[0]) =>
    flow.store.getState().answer(a);
  return {
    flow,
    docs,
    disk,
    show,
    notify,
    terminals,
    flush,
    question,
    answer,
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
  it("a save dialog cancelled, or a file changed on disk meanwhile, keeps everything open", async () => {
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
    t.docs("p2").getState().open("b.txt");
    await t.flush();
    t.docs("p2").getState().edit("b.txt", "mine");
    t.disk["b.txt"] = "theirs";
    closing = t.flow.confirm(["p2"], { window: false });
    await t.flush();
    t.answer("save");
    expect(await closing).toBe(false);
    expect(t.disk["b.txt"]).toBe("theirs");
    expect(t.docs("p2").getState().docs[0]!.text).toBe("mine");
    expect(t.show).toHaveBeenCalledWith("p2", "b.txt");
  });

  it("other unsaved work: listed, Cancel keeps it, Save all saves it, one that cannot be saved keeps everything open", async () => {
    const unsaved = new Set<string>();
    let refused = false;
    const shown = vi.fn();
    const item = (id: string) => ({ id, title: `${id} (Settings, not saved)` });
    const t = setup([], {
      other: (projectId) =>
        ["font", "theme"]
          .filter((id) => projectId === "p1" && unsaved.has(id))
          .map((id) => ({
            ...item(id),
            save: async () => !refused && unsaved.delete(id),
            show: () => shown(projectId, id),
          })),
    });
    const close = async (answer: "cancel" | "save" | "discard") => {
      const closing = t.flow.confirm(["p1", "p2"], { window: true });
      await t.flush();
      const { items } = t.question()!;
      t.answer(answer);
      return { closed: await closing, items };
    };
    expect(await t.flow.confirm(["p1"], { window: false })).toBe(true);
    for (const id of ["font", "theme"]) unsaved.add(id);
    expect(await close("cancel")).toEqual({
      closed: false,
      items: ["font", "theme"].map((id) => ({ projectId: "p1", project: "alpha", ...item(id) })),
    });
    expect(unsaved.size).toBe(2);
    refused = true;
    expect((await close("save")).closed).toBe(false);
    expect(shown).toHaveBeenCalledExactlyOnceWith("p1", "font");
    refused = false;
    t.docs("p1").getState().open("a.txt");
    await t.flush();
    t.docs("p1").getState().edit("a.txt", "one!");
    expect((await close("save")).closed).toBe(true);
    expect(unsaved.size).toBe(0);
    expect(t.disk["a.txt"]).toBe("one!");
    unsaved.add("font");
    expect((await close("discard")).closed).toBe(true);
    expect(unsaved.size).toBe(1);
  });

  const ask: Partial<ClaudeStatus> = { event: "SessionStart" };
  const onError: Partial<ClaudeStatus> = { event: "StopFailure" };
  it.each<[string, AgentId, Partial<ClaudeStatus> | null, boolean]>([
    ["idle at its prompt", "claude", {}, false],
    ["busy", "claude", { state: "busy" }, true],
    ["asking", "claude", { state: "asking" }, true],
    ["in an unknown state", "claude", { state: "unknown" }, true],
    ["with an ended session", "claude", { state: "ended" }, true],
    ["idle with background tasks", "claude", { detail: "background" }, true],
    ["without hooks", "claude", null, true],
    // Its prompt is seen, so what it said last does not matter.
    ["idle, nothing asked yet", "copilot", ask, false],
    ["idle after an error", "copilot", onError, false],
    // Its prompt is not seen: only the end of a turn says that nothing is written there.
    ["idle after a turn", "codex", {}, false],
    ["idle, nothing asked yet", "codex", ask, true],
    ["idle after an error", "codex", onError, true],
    ["idle after a turn that Kodare began over a draft", "codex", { detail: "draft" }, true],
    // It never says that something is written there.
    ["idle after a turn", "opencode", {}, true],
  ])("%s, %s: whether it is a running job", (_, agent, claude, running) => {
    const now = claude && claudeStatus(claude);
    expect(isRunningJob("claude", now, agentInfo(agent))).toBe(running);
    // The program in the terminal decides, whatever the agent said last.
    expect(isRunningJob("other", now, agentInfo(agent))).toBe(true);
    expect(isRunningJob("shell", now, agentInfo(agent))).toBe(false);
  });

  it("text not sent in an agent's prompt is asked about, and so is what may be there", async () => {
    const claude = (patch: Partial<ClaudeStatus> = {}): Status => ({
      ...status("p1", "claude", "claude"),
      claude: claudeStatus(patch),
    });
    const asked = async (now: Status, holds: boolean) => {
      const t = setup([now, status("p1", "personal", "shell")], { unsent: () => holds });
      const closing = t.flow.confirm(["p1"], { window: false });
      await t.flush();
      const items = t.question()?.items ?? null;
      t.answer("cancel");
      expect(await closing).toBe(items === null);
      return items;
    };
    const item = { projectId: "p1", project: "alpha", role: "claude", claude: true };
    expect(await asked(claude(), false)).toBeNull();
    expect(await asked(claude(), true)).toEqual([{ ...item, unsent: true }]);
    expect(await asked(claude({ state: "busy" }), true)).toEqual([item]);
    onlyCodex();
    expect(await asked(claude(), false)).toBeNull();
    expect(await asked(claude({ event: "SessionStart" }), false)).toEqual([
      { ...item, unsent: "maybe" },
    ]);
  });

  it("terminals that cannot be checked are asked about anyway", async () => {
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

  it("the save dialog of an untitled document has the screen to itself, and the rest is saved after it", async () => {
    const t = setup();
    const docs = t.docs("p1");
    docs.getState().newUntitled();
    const untitled = docs.getState().docs[0]!.id;
    docs.getState().edit(untitled, "fresh");
    docs.getState().open("a.txt");
    await t.flush();
    docs.getState().edit("a.txt", "one!");
    let closed: boolean | null = null;
    const closing = t.flow.confirm(["p1"], { window: false }).then((r) => (closed = r));
    await t.flush();
    t.answer("save");
    await t.flush();
    expect(t.question()).toBeNull();
    // Something else in the store changes while the dialog is open.
    docs.getState().edit("a.txt", "one!!");
    await t.flush();
    expect(closed).toBeNull();
    expect(t.disk["a.txt"]).toBe("one");
    await docs.getState().saveAsPath(untitled, "fresh.txt");
    await closing;
    expect(closed).toBe(true);
    expect(t.disk).toMatchObject({ "fresh.txt": "fresh", "a.txt": "one!!" });
  });

  it("a window close asks only about what is not kept as a draft; a project close about all", async () => {
    const item = (id: string, form: boolean, window?: FormWindow) => ({
      id,
      title: id,
      save: async () => true,
      show: vi.fn(),
      form,
      window,
    });
    const keep = vi.fn(async (project: string) => ({
      documents: new Set(project === "p1" ? ["a.txt"] : []),
      forms: project === "p1",
      windows: project === "p1" ? (["tasks"] as const) : [],
    }));
    const others = [
      item("answer", true),
      item("settings", false),
      item("in-tasks", false, "tasks"),
      item("in-inbox", false, "decisions"),
    ];
    const t = setup([], { other: () => others, keep });
    for (const project of ["p1", "p2"]) t.docs(project).getState().open("a.txt");
    t.docs("p1").getState().open("b.txt");
    await t.flush();
    for (const project of ["p1", "p2"]) t.docs(project).getState().edit("a.txt", "one!");
    t.docs("p1").getState().edit("b.txt", "two!");
    const asked = () => {
      const q = t.question();
      return q?.kind === "unsaved" ? q.items.map((i) => `${i.projectId} ${i.id}`) : null;
    };
    let closing = t.flow.confirm(["p1", "p2"], { window: true });
    await t.flush();
    expect(asked()).toEqual([
      "p1 b.txt",
      "p1 settings",
      "p1 in-inbox",
      "p2 a.txt",
      "p2 answer",
      "p2 settings",
      "p2 in-tasks",
      "p2 in-inbox",
    ]);
    t.answer("cancel");
    expect(await closing).toBe(false);
    keep.mockClear();
    closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    expect(asked()).toEqual([
      "p1 a.txt",
      "p1 b.txt",
      "p1 answer",
      "p1 settings",
      "p1 in-tasks",
      "p1 in-inbox",
    ]);
    expect(keep).not.toHaveBeenCalled();
    t.answer("cancel");
    expect(await closing).toBe(false);
  });

  it("drafts that could not be written: the window close asks as without them", async () => {
    const t = setup([], {
      keep: async () => {
        throw new Error("disk full");
      },
    });
    t.docs("p1").getState().open("a.txt");
    await t.flush();
    t.docs("p1").getState().edit("a.txt", "one!");
    const closing = t.flow.confirm(["p1"], { window: true });
    await t.flush();
    expect(t.question()).toMatchObject({ kind: "unsaved", items: [{ id: "a.txt" }] });
    t.answer("cancel");
    expect(await closing).toBe(false);
  });

  it("text typed while the last question was open is asked about; Cancel there keeps everything open", async () => {
    const t = setup([status("p1", "personal", "other")]);
    t.docs("p1").getState().open("a.txt");
    await t.flush();
    const closing = t.flow.confirm(["p1"], { window: false });
    await t.flush();
    expect(t.question()?.kind).toBe("jobs");
    t.docs("p1").getState().edit("a.txt", "typed");
    t.answer("close");
    await t.flush();
    expect(t.question()).toMatchObject({ kind: "unsaved", items: [{ id: "a.txt" }] });
    t.answer("cancel");
    expect(await closing).toBe(false);
  });

  describe("Claude's status after the questions", () => {
    const saving = () => {
      let finish: (o: SaveOutcome[]) => void = () => undefined;
      let tell: (projectId: string) => void = () => undefined;
      const stop = vi.fn();
      const save: ClaudeSave = {
        projectIds: ["p1"],
        done: new Promise<SaveOutcome[]>((r) => (finish = r)),
        onSaved: (listener) => (tell = listener),
        stop,
      };
      return {
        save,
        saved: (id: string) => tell(id),
        finish: (state: SaveOutcome["state"] = "saved", reason: string | null = null) =>
          finish([{ projectId: "p1", state, reason }]),
        stop,
      };
    };

    it("asks every question first; only after Close anyway is Claude asked to save, and nothing is asked after the save", async () => {
      const s = saving();
      const claudeSave = vi.fn(async () => s.save);
      const t = setup([status("p1", "claude", "claude")], { claudeSave });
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
      // Whether it is idle cannot be told safely.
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
      s.saved("p1");
      expect(t.question()).toMatchObject({ items: [{ projectId: "p1", outcome: "saved" }] });
      expect(onAnswered).not.toHaveBeenCalled(); // the backend's timeout waits for the save too
      s.finish("saved");
      expect(await result).toBe(true);
      // The terminal's end (SIGHUP) ends Claude Code.
      expect(t.question()).toBeNull();
      expect(s.stop).toHaveBeenCalled();
      expect(onAsk).toHaveBeenCalledTimes(1);
      expect(onAnswered).toHaveBeenCalledTimes(1);
    });

    it("Cancel while Claude saves keeps everything open and stops the save: nothing more is typed", async () => {
      const s = saving();
      const t = setup([status("p1", "claude", "claude")], { claudeSave: async () => s.save });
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

    it.each([
      ["timed out", "notWritten", null, "cancel", false],
      ["could not be asked", "notAsked", "Your unsent text is in its prompt", "close", true],
    ] as const)(
      "a save that %s is said, beside a project it says nothing about; the answer decides",
      async (_, outcome, reason, answer, closes) => {
        const s = saving();
        const t = setup([], {
          claudeSave: async () => ({ ...s.save, projectIds: ["p1", "p2"] }),
        });
        const closing = t.flow.confirm(["p1", "p2"], { window: true });
        await t.flush();
        s.finish(outcome, reason);
        await t.flush();
        expect(t.question()).toMatchObject({
          kind: "saving",
          items: [
            { projectId: "p1", outcome, reason },
            { projectId: "p2", outcome: "notAsked" },
          ],
        });
        expect(s.stop).toHaveBeenCalled();
        t.answer(answer);
        expect(await closing).toBe(closes);
      },
    );
  });
});

describe("terminals that can go on without the window", () => {
  function going(
    statuses: Status[],
    choices: Record<string, OnClose> | null = {},
    { told, trusted = true }: { told?: () => Promise<void>; trusted?: boolean } = {},
  ) {
    const saved: string[][] = [];
    const goOn = {
      choices: vi.fn(async (ids: readonly string[]) =>
        choices === null ? null : new Map(ids.map((id) => [id, choices[id] ?? ("ask" as const)])),
      ),
      canRemember: () => trusted,
      remember: vi.fn(async () => undefined),
      tell: vi.fn(told ?? (async () => undefined)),
    };
    const claudeSave = async (ids: readonly string[]) => {
      saved.push([...ids]);
      return null;
    };
    const f = setup(statuses, { claudeSave, goOn });
    return { ...f, goOn, saved, close: () => f.flow.confirm(["p1", "p2"], { window: true }) };
  }
  const idle = (projectId: string) => ({
    ...status(projectId, "claude", "claude"),
    claude: { state: "idle", detail: null } as Status["claude"],
  });

  it("asks once about all that runs, an idle Claude Code too; Keep running saves nothing and tells the service", async () => {
    const f = going([
      idle("p1"),
      status("p1", "personal", "shell"),
      status("p2", "personal", "other"),
    ]);
    const closing = f.close();
    await f.flush();
    expect(f.question()).toMatchObject({
      kind: "goOn",
      window: true,
      remember: true,
      items: [
        { projectId: "p1", role: "claude", claude: true },
        { projectId: "p2", role: "personal", claude: false },
      ],
    });
    f.answer("keep");
    expect(await closing).toBe(true);
    expect(f.goOn.tell).toHaveBeenCalledExactlyOnceWith(["p1", "p2"]);
    expect(f.saved).toEqual([]);
    expect(f.goOn.remember).not.toHaveBeenCalled();
  });

  it("a service that cannot be told keeps the window open: nothing that was to go on is lost", async () => {
    const f = going(
      [status("p1", "claude", "claude")],
      { p1: "keep" },
      {
        told: async () => Promise.reject({ kind: "Unavailable", message: "no answer" }),
      },
    );
    expect(await f.close()).toBe(false);
    expect(f.notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("no answer"));
  });
});
