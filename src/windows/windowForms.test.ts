// Real windows, keepers and main-window link; only the backend is fake, holding the drafts as
// src-tauri/src/window_forms.rs and drafts.rs do.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bootstrapInbox,
  createDecisionDrafts,
  type DraftsStore as AnswersStore,
} from "../features/decisions";
import { bootstrapTasksWindow, taskEdits } from "../features/tasks";
import { createTaskEdits } from "../features/tasks/taskEdits";
import {
  IpcError,
  type Draft,
  type FormDraft,
  type FormWindow,
  type MainWindowEvent,
  type InboxSnapshot,
  type TasksWindowSnapshot,
} from "../ipc/types";
import { formSource } from "../session/formSource";
import * as D from "../state/documents";
import { createDocumentsStore } from "../state/documentsStore";
import { createDraftKeeper, DRAFT_DELAY_MS } from "../state/drafts";
import { forgetFormTexts, setFormText } from "../state/formTexts";
import { createWindowsLink, takeForms } from "./mainLink";

const PROJECTS = [
  { id: "p1", name: "one", root: "/one", agent: "claude" as const },
  { id: "p2", name: "two", root: "/two", agent: "claude" as const },
];
const ID = "DEC-000001";
const TASK = "TASK-000001";

const answer = (comment: string) => ({
  mode: "answer",
  values: { q1: { options: ["a"], comment } },
  note: "",
  expected: { decisionSha256: "h", activeVersion: null, activeSha256: null },
});
const edit = (title: string) => ({ origin: { title: "Old" }, fields: { title } });

function kodare() {
  const disk = new Map<string, Draft>();
  const held = new Map<FormWindow, FormDraft[]>();
  const kept = new Map<number, boolean>();
  let refused = false;
  let savedMs = 0;
  let state = {
    projects: PROJECTS,
    active: "p1",
    request: null,
    alwaysOnTop: false,
    keepDrafts: true,
    keepAsked: null as InboxSnapshot["keepAsked"],
  };
  let toMain: (e: MainWindowEvent) => void = () => undefined;
  const pages = new Map<FormWindow, (s: InboxSnapshot & TasksWindowSnapshot) => void>();
  /** A page's code stays in this process: what it does after its end reaches nothing. */
  const living = new Map<FormWindow, object>();
  const closeAsked = { decisions: 0, tasks: 0 };
  const closed: FormWindow[] = [];
  const send = (over: Partial<typeof state> = {}) => {
    state = { ...state, ...over };
    for (const [window, push] of pages) push({ ...state, closeAsked: closeAsked[window] });
  };

  const store = {
    write: vi.fn(async (id: string, d: Draft) => {
      if (refused) throw new IpcError("Io", "disk full");
      disk.set(`${id} ${d.key}`, { ...d, savedMs: ++savedMs });
    }),
    list: async (id: string) => {
      const written = [...held.values()].flat().map((d) => `${d.projectId} ${d.key}`);
      return [...disk]
        .filter(([k]) => k.startsWith(`${id} `) && !written.includes(k))
        .map(([, d]) => d);
    },
    remove: async (id: string, key: string) => void disk.delete(`${id} ${key}`),
  };

  const gone = (window: FormWindow) => {
    const drafts = held.get(window) ?? [];
    held.delete(window);
    pages.delete(window);
    living.delete(window);
    closeAsked[window] = 0;
    if (drafts.length > 0) toMain({ kind: "formsLeft", window, drafts });
    toMain(window === "tasks" ? { kind: "taskEdits", edits: [] } : { kind: "drafts", drafts: [] });
  };
  /** The user's ✕, or the page's own close. */
  const close = async (window: FormWindow) => {
    if (held.get(window)?.some((d) => !d.settled)) {
      closeAsked[window]++;
      send();
    } else {
      closed.push(window);
      gone(window);
    }
    await vi.advanceTimersByTimeAsync(0);
  };
  const shared = (window: FormWindow) => {
    const page = {};
    living.set(window, page);
    const lives =
      <A extends unknown[]>(call: (...args: A) => Promise<void>) =>
      async (...args: A) => {
        if (living.get(window) === page) await call(...args);
      };
    return {
      draftsWrite: lives(store.write),
      draftsDelete: lives(store.remove),
      sideWindowForms: lives(async (drafts: FormDraft[]) => void held.set(window, drafts)),
      sideWindowKept: lives(async (seq: number, ok: boolean) => void kept.set(seq, ok)),
      sideWindowCloseHeard: async () => undefined,
    };
  };
  const never = () => Promise.reject(new Error("not in this test"));
  const listen = (window: FormWindow) => async (on: (s: never) => void) => {
    pages.set(window, on as never);
    on({ ...state, closeAsked: 0 } as never);
  };

  const openInbox = async () => {
    const page = bootstrapInbox({
      ...shared("decisions"),
      decisionsListen: async () => undefined,
      decisionsList: never,
      decisionShow: never,
      decisionsArchived: never,
      decisionAnswer: never,
      inboxListen: listen("decisions"),
      inboxOptionsSet: never,
      inboxClose: () => close("decisions"),
      inboxDrafts: async (drafts) => toMain({ kind: "drafts", drafts }),
      inboxOpenFile: never,
      clipboardWrite: never,
    });
    await vi.advanceTimersByTimeAsync(0);
    return page;
  };
  const openTasks = async () => {
    const page = bootstrapTasksWindow({
      ...shared("tasks"),
      tasksListen: async () => undefined,
      tasksList: never,
      taskShow: never,
      taskSetStatus: never,
      taskReorder: never,
      taskUpdate: never,
      taskComment: never,
      taskSendBack: never,
      taskArchive: never,
      taskDelete: never,
      tasksWindowListen: listen("tasks"),
      tasksWindowOptionsSet: never,
      tasksWindowClose: () => close("tasks"),
      tasksWindowEdited: async (edits) => toMain({ kind: "taskEdits", edits }),
      tasksWindowOpenTask: never,
      clipboardWrite: never,
    });
    await vi.advanceTimersByTimeAsync(0);
    return page;
  };

  const openMain = async () => {
    const notices: string[] = [];
    const notify = (text: string) => void notices.push(text);
    const answers = createDecisionDrafts({ answer: vi.fn() });
    const tasks = createTaskEdits();
    const docs = createDocumentsStore("p1", { fsReadFile: vi.fn(), fsWriteFile: vi.fn() }, notify);
    const came: string[] = [];
    const keeper = createDraftKeeper({
      projectId: "p1",
      docs,
      forms: formSource("p1", answers, tasks),
      services: store,
      enabled: state.keepDrafts,
      notify,
      onForms: (ids) => void came.push(...ids),
    });
    const link = createWindowsLink({
      listen: async (on) => void (toMain = on),
      openFile: vi.fn(),
      openDecision: vi.fn(),
      formsLeft: (window, left, items) =>
        void takeForms(
          { offer: async (id, keys) => (id === "p1" ? keeper.offer(keys) : undefined), notify },
          window,
          left,
          items,
        ),
    });
    await link.start();
    await keeper.offer();
    await vi.advanceTimersByTimeAsync(0);
    const untitled = () =>
      docs
        .getState()
        .docs.filter((d) => d.kind === "untitled")
        .map((d) => D.currentText(d));
    const end = () => keeper.dispose();
    return { answers, tasks, docs, keeper, notices, came, untitled, end };
  };
  const ask = async (projectId: string, discard = false) => {
    const seq = (state.keepAsked?.seq ?? 0) + 1;
    send({ keepAsked: { seq, projectId, discard } });
    await vi.advanceTimersByTimeAsync(0);
    return kept.get(seq);
  };
  const crash = async (window: FormWindow) => {
    gone(window);
    await vi.advanceTimersByTimeAsync(0);
  };
  const texts = () => [...disk.values()].map((d) => d.text);
  return {
    disk,
    held,
    closed,
    send,
    openInbox,
    openTasks,
    openMain,
    close,
    crash,
    ask,
    texts,
    refuse: (on: boolean) => void (refused = on),
  };
}

const write = (answers: AnswersStore, comment: string, projectId = "p1") =>
  answers.getState().restore(projectId, { [ID]: answer(comment) });
const commentOf = (answers: AnswersStore) =>
  answers.getState().drafts[`p1\n${ID}`]?.values.q1?.comment;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  taskEdits.setState({ edits: {} });
  forgetFormTexts("p1");
  vi.useRealTimers();
});

describe("what is half-written in the Decision Inbox and Tasks windows", () => {
  it("is back in the main window after a crash or logout of Kodare, in one place only", async () => {
    const k = kodare();
    write((await k.openInbox()).answering.drafts, "half");
    await k.openTasks();
    taskEdits.getState().restore("p1", { [TASK]: edit("New") });
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(k.disk.size).toBe(2);
    // The next start: no page of the earlier one lives.
    k.held.clear();
    const main = await k.openMain();
    expect(commentOf(main.answers)).toBe("half");
    expect(main.tasks.getState().keep("p1")).toEqual({ [TASK]: edit("New") });
    expect(main.came).toEqual([ID, TASK]);
    expect([...k.disk.keys()]).toEqual(["p1 forms"]);
    expect(main.untitled()).toEqual([]);

    // Killed before the window's draft was deleted: the same text twice is one.
    main.end();
    k.disk.set("p1 window-x-forms", { ...k.disk.get("p1 forms")!, key: "window-x-forms" });
    const again = await k.openMain();
    expect(commentOf(again.answers)).toBe("half");
    expect(again.untitled()).toEqual([]);
    expect([...k.disk.keys()]).toEqual(["p1 forms"]);
  });

  it("the main window leaves the draft of a living window alone", async () => {
    const k = kodare();
    const { answering } = await k.openInbox();
    write(answering.drafts, "half");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    const main = await k.openMain();
    expect(commentOf(main.answers)).toBeUndefined();
    expect(k.disk.size).toBe(1);
    expect(commentOf(answering.drafts)).toBe("half");
  });

  it("moves to the main window when its window is closed, without a question", async () => {
    const k = kodare();
    const main = await k.openMain();
    const { inbox, answering } = await k.openInbox();
    // Closed at once: no draft of it is on disk yet.
    write(answering.drafts, "just typed");
    await k.close("decisions");
    expect(inbox.getState().closeAsked).toBe(false);
    expect(k.closed).toEqual(["decisions"]);
    expect(commentOf(main.answers)).toBe("just typed");
    expect([...k.disk.keys()]).toEqual(["p1 forms"]);

    const tasks = await k.openTasks();
    taskEdits.getState().restore("p1", { [TASK]: edit("New") });
    await k.close("tasks");
    expect(tasks.window.getState().closeAsked).toBe(false);
    expect(k.closed).toEqual(["decisions", "tasks"]);
    expect(main.tasks.getState().keep("p1")).toEqual({ [TASK]: edit("New") });
    expect(main.notices).toEqual([]);
  });

  it("with another answer to the same decision in the main window both are kept", async () => {
    const k = kodare();
    const main = await k.openMain();
    const { answering } = await k.openInbox();
    write(answering.drafts, "from the Inbox");
    write(main.answers, "from the panel");
    await k.close("decisions");
    expect(commentOf(main.answers)).toBe("from the panel");
    expect(main.untitled()).toEqual([
      `Answer to ${ID}\n\nq1\ncomment: from the Inbox\noptions: a\n`,
    ]);
    expect([...k.disk.keys()].sort()).toEqual(["p1 forms", "p1 untitled:Untitled-1"]);
  });

  it("a draft that cannot be written: the window asks, and only about that project", async () => {
    const k = kodare();
    const main = await k.openMain();
    const { inbox, answering } = await k.openInbox();
    write(answering.drafts, "kept", "p2");
    expect(await k.ask("p2")).toBe(true);
    k.refuse(true);
    write(answering.drafts, "half");
    expect(await k.ask("p1")).toBe(false);
    await k.close("decisions");
    expect(k.closed).toEqual([]);
    expect(inbox.getState()).toMatchObject({ closeAsked: true, unkept: ["p1"] });
    expect(inbox.getState().notice?.text).toContain("disk full");
    // Closed by the backend all the same (its page hung): the main window says what is lost.
    await k.crash("decisions");
    expect(main.notices).toEqual([
      `The Decision Inbox window stopped. What was half-written there is lost: ${ID}`,
    ]);
  });

  it("its page ends: the main window has the text at once and says so", async () => {
    const k = kodare();
    const main = await k.openMain();
    write((await k.openInbox()).answering.drafts, "half");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    await k.crash("decisions");
    expect(commentOf(main.answers)).toBe("half");
    expect(main.notices).toEqual([
      "The Decision Inbox window stopped. The last seconds of what was written there may be lost.",
    ]);
    // The new page writes under a key of its own.
    const { answering } = await k.openInbox();
    write(answering.drafts, "later");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(k.disk.size).toBe(2);
  });

  it("a project closed: what was asked about goes, a comment stays, and the page writes no more", async () => {
    const k = kodare();
    await k.openTasks();
    taskEdits.getState().restore("p1", { [TASK]: edit("New") });
    setFormText("p1", `comment:${TASK}`, "Looks");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(await k.ask("p1", true)).toBe(true);
    expect(k.texts().map((t) => JSON.parse(t) as unknown)).toEqual([
      { texts: { [`comment:${TASK}`]: "Looks" } },
    ]);
    k.send({ projects: [PROJECTS[1]!], active: "p2" });
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(taskEdits.getState().edits).toEqual({});
    expect(k.disk.size).toBe(1);
    expect(k.held.get("tasks")).toEqual([]);
  });

  it("a project closed without that word reaching the page: its drafts stay on disk", async () => {
    const k = kodare();
    await k.openTasks();
    setFormText("p1", `comment:${TASK}`, "Looks");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    k.send({ projects: [PROJECTS[1]!], active: "p2" });
    forgetFormTexts("p1");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(k.texts()[0]).toContain("Looks");
  });
});
