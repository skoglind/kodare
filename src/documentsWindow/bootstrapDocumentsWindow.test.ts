// TASK-000090: the Documents window's composition root against a fake backend — the main window's open requests and
// hand-overs, the tabs report, one place at a time, the hand-back before a project closes, file sync and the close
// question.
import { describe, expect, it, vi } from "vitest";
import type {
  Baseline,
  DocumentsWindowEvent,
  EffectiveSettings,
  FileContent,
  SessionStatus,
  WatchBatch,
  WindowTab,
  WriteOutcome,
} from "../ipc/types";
import * as D from "../state/documents";
import { editorPrefsStore } from "../ui/documents/editorPrefs";
import { bootstrapDocumentsWindow, type DocumentsWindowIpc } from "./bootstrapDocumentsWindow";
import { parseDoc } from "./messages";

const base = (size: number): Baseline => ({ mtimeNs: String(size), size, sha256: `h${size}` });
const flush = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const disk: Record<string, string> = { "a.txt": "one", "b.txt": "two" };
  let onEvent: (e: DocumentsWindowEvent) => void = () => {};
  let onBatch: (b: WatchBatch) => void = () => {};
  const tabs = vi.fn(async (_p: string, _t: WindowTab[]) => {});
  const ipc = {
    settingsLoad: vi.fn(async () => ({
      settings: {
        documents: { keepDrafts: false, defaultMode: "edit", tabWidth: 4, inlineBlame: true },
        keyboard: { shortcuts: {} },
      } as unknown as EffectiveSettings,
      notices: [],
      globalVersion: null,
      projectVersion: null,
      shared: null,
    })),
    fsReadFile: vi.fn(async (_id: string, path: string): Promise<FileContent> => {
      const text = disk[path];
      if (text === undefined) throw new Error("gone");
      return { kind: "text", text, editable: true, baseline: base(text.length) };
    }),
    fsWriteFile: vi.fn(
      async (_id: string, path: string, content: string): Promise<WriteOutcome> => {
        disk[path] = content;
        return { kind: "saved", baseline: base(content.length) };
      },
    ),
    fsEditorConfig: vi.fn(async () => ({ files: [], problems: [] })),
    projectTrustStatus: vi.fn(async () => ({ trusted: false, root: "/p" })),
    draftsWrite: vi.fn(async () => {}),
    draftsDelete: vi.fn(async () => {}),
    documentsWindowListen: vi.fn(async (on: (e: DocumentsWindowEvent) => void) => {
      onEvent = on;
    }),
    documentsWindowWatchListen: vi.fn(async (on: (b: WatchBatch) => void) => {
      onBatch = on;
    }),
    documentsWindowTabs: tabs,
    documentsWindowToMain: vi.fn(async (_p: string, _b: unknown, _f: boolean) => {}),
    documentsWindowReturned: vi.fn(async (_seq: number, _docs: unknown[]) => {}),
    documentsWindowOptionsSet: vi.fn(async () => {}),
    documentsWindowClose: vi.fn(async (_jobsConfirmed: boolean) => {}),
    documentsTerminalStatus: vi.fn(async (_ids: string[]): Promise<SessionStatus[]> => []),
  };
  const app = bootstrapDocumentsWindow(ipc as unknown as DocumentsWindowIpc);
  const state = (
    active: string,
    more: Partial<Extract<DocumentsWindowEvent, { kind: "state" }>> = {},
  ) =>
    onEvent({
      kind: "state",
      projects: [
        { id: "p1", name: "one", root: "/one" },
        { id: "p2", name: "two", root: "/two" },
      ],
      active,
      panelTabs: {},
      alwaysOnTop: false,
      reopenAtStart: false,
      closeAsked: 0,
      ...more,
    });
  const message = (projectId: string, body: unknown) =>
    onEvent({ kind: "message", projectId, body });
  const docs = (projectId: string) => app.storeFor(projectId).getState().docs;
  return {
    app,
    ipc,
    disk,
    state,
    message,
    docs,
    tabs,
    event: (e: DocumentsWindowEvent) => onEvent(e),
    batch: (b: WatchBatch) => onBatch(b),
  };
}

describe("the Documents window's composition (TASK-000090)", () => {
  it("opens what the main window sends, in the project it names, follows the active project and reports its tabs", async () => {
    const t = setup();
    await flush();
    t.state("p1");
    expect(t.app.window.getState().current).toBe("p1");
    t.message("p1", { kind: "open", path: "a.txt", options: { preview: true } });
    // A malformed or foreign message opens nothing.
    t.message("p1", { kind: "open", path: "/etc/passwd" });
    t.message("gone", { kind: "open", path: "a.txt" });
    await flush();
    expect(t.docs("p1").map((d) => d.id)).toEqual(["a.txt"]);
    expect(t.tabs).toHaveBeenLastCalledWith("p1", [
      { id: "a.txt", path: "a.txt", root: "project", unsaved: false },
    ]);
    t.app.storeFor("p1").getState().edit("a.txt", "edited");
    await flush();
    expect(t.tabs).toHaveBeenLastCalledWith("p1", [
      { id: "a.txt", path: "a.txt", root: "project", unsaved: true },
    ]);
    t.state("p2");
    expect(t.app.window.getState().current).toBe("p2");
  });

  it("its editors follow `documents.scrollPastEnd` (TASK-000097) and `documents.minimap` (TASK-000096)", async () => {
    const t = setup();
    t.ipc.settingsLoad.mockImplementation(async () => ({
      settings: {
        documents: {
          keepDrafts: false,
          tabWidth: 4,
          inlineBlame: true,
          scrollPastEnd: false,
          minimap: false,
        },
        keyboard: { shortcuts: {} },
      } as unknown as EffectiveSettings,
      notices: [],
      globalVersion: null,
      projectVersion: null,
      shared: null,
    }));
    try {
      await flush();
      t.batch({ projects: [], globalSettings: true, rescan: false });
      await flush();
      expect(editorPrefsStore.getState().scrollPastEnd).toBe(false);
      expect(editorPrefsStore.getState().minimap).toBe(false);
    } finally {
      editorPrefsStore.setState({ scrollPastEnd: true, minimap: true });
    }
  });

  it("its editors follow each project's own indentation over the global one (TASK-000103)", async () => {
    const t = setup();
    let projectIndent: { indentWith: "tabs" | null; tabWidth: number | null } = {
      indentWith: "tabs",
      tabWidth: 3,
    };
    t.ipc.settingsLoad.mockImplementation(async (id?: string) => ({
      settings: {
        documents: { keepDrafts: false, tabWidth: 8, indentWith: "spaces", inlineBlame: true },
        keyboard: { shortcuts: {} },
      } as unknown as EffectiveSettings,
      notices: [],
      globalVersion: null,
      projectVersion: null,
      shared:
        id === undefined
          ? null
          : ({
              sources: {},
              movable: [],
              exclude: [],
              documents: projectIndent,
              gitignore: { state: "shared" },
              layout: null,
            } as never),
    }));
    try {
      await flush();
      expect(editorPrefsStore.getState()).toMatchObject({ indentWith: "spaces", tabWidth: 8 });
      t.state("p1");
      t.app.storeFor("p1");
      await flush();
      expect(t.ipc.settingsLoad).toHaveBeenCalledWith("p1");
      expect(editorPrefsStore.getState().projects.p1).toEqual({ indentWith: "tabs", tabWidth: 3 });
      // Its settings file changed: read again.
      projectIndent = { indentWith: null, tabWidth: 2 };
      t.batch({
        projects: [{ id: "p1", paths: [".kodare/config.json"] }],
        globalSettings: false,
        rescan: false,
      });
      await flush();
      expect(editorPrefsStore.getState().projects.p1).toEqual({ indentWith: null, tabWidth: 2 });
      // The project closed in the main window: forgotten.
      t.state("p2", { projects: [{ id: "p2", name: "two", root: "/two" }] });
      expect(editorPrefsStore.getState().projects.p1).toBeUndefined();
    } finally {
      editorPrefsStore.setState({ indentWith: "auto", tabWidth: 4, projects: {} });
    }
  });

  it("an open of a document that is open in the panel goes there", async () => {
    const t = setup();
    await flush();
    t.state("p1", { panelTabs: { p1: ["b.txt"] } });
    t.app
      .storeFor("p1")
      .getState()
      .open("b.txt", { goto: { line: 2 } });
    await flush();
    expect(t.docs("p1")).toEqual([]);
    expect(t.ipc.documentsWindowToMain).toHaveBeenCalledWith(
      "p1",
      { kind: "open", path: "b.txt", options: { goto: { line: 2 } } },
      true,
    );
    // A decision or a task always opens in the panel; a commit here.
    t.app.storeFor("p1").getState().openView(D.taskViewOf("TASK-000001"));
    t.app.storeFor("p1").getState().openView(D.commitView("abcdef12"));
    await flush();
    expect(t.ipc.documentsWindowToMain).toHaveBeenLastCalledWith(
      "p1",
      { kind: "view", view: "task:TASK-000001" },
      true,
    );
    expect(t.docs("p1").map((d) => d.id)).toEqual([D.viewTabId(D.commitView("abcdef12"))]);
    // The main window cannot make it show Settings or a task here.
    t.message("p1", { kind: "view", view: D.taskViewOf("TASK-000002") });
    expect(t.docs("p1")).toHaveLength(1);
  });

  it("Move to panel hands the tab over with its unsaved text", async () => {
    const t = setup();
    await flush();
    t.state("p1");
    t.message("p1", { kind: "open", path: "a.txt", options: {} });
    await flush();
    t.app.storeFor("p1").getState().edit("a.txt", "moved");
    await t.app.moveToPanel("p1", "a.txt");
    expect(t.docs("p1")).toEqual([]);
    const [, body] = t.ipc.documentsWindowToMain.mock.calls[0]!;
    const doc = parseDoc((body as { doc: unknown }).doc)!;
    expect(D.currentText(doc)).toBe("moved");
  });

  it("hands its unsaved documents of closing projects back, and keeps the rest", async () => {
    const t = setup();
    await flush();
    t.state("p1");
    t.message("p1", { kind: "open", path: "a.txt", options: {} });
    t.message("p1", { kind: "open", path: "b.txt", options: {} });
    await flush();
    t.app.storeFor("p1").getState().edit("a.txt", "unsaved");
    t.event({ kind: "return", seq: 7, projectIds: ["p1"] });
    await flush();
    const [seq, docs] = t.ipc.documentsWindowReturned.mock.calls[0]!;
    expect(seq).toBe(7);
    expect(docs).toHaveLength(1);
    const back = docs[0] as { projectId: string; doc: D.Doc };
    expect(back.projectId).toBe("p1");
    expect(D.currentText(back.doc)).toBe("unsaved");
    expect(t.docs("p1").map((d) => d.id)).toEqual(["b.txt"]);
  });

  it("a file changed on disk reads again in its tab", async () => {
    const t = setup();
    await flush();
    t.state("p1");
    t.message("p1", { kind: "open", path: "a.txt", options: {} });
    await flush();
    t.disk["a.txt"] = "changed";
    t.batch({ projects: [{ id: "p1", paths: ["a.txt"] }], globalSettings: false, rescan: false });
    await flush();
    await flush();
    const a = t.docs("p1")[0]!;
    expect(D.currentText(a)).toBe("changed");
  });

  it("closing with unsaved documents asks first; Discard lets the window close", async () => {
    const t = setup();
    await flush();
    t.state("p2");
    t.message("p1", { kind: "open", path: "a.txt", options: {} });
    await flush();
    t.app.storeFor("p1").getState().edit("a.txt", "unsaved");
    t.state("p2", { closeAsked: 1 });
    await flush();
    // The question shows on p1's tabs.
    expect(t.app.window.getState().current).toBe("p1");
    expect(t.app.storeFor("p1").getState().pendingClose?.queue).toEqual(["a.txt"]);
    await t.app.storeFor("p1").getState().answerClose("discard");
    await flush();
    await flush();
    expect(t.ipc.documentsWindowClose).toHaveBeenCalled();
    expect(t.app.window.getState().current).toBe("p2");
    // Cancel keeps it open.
    t.message("p1", { kind: "open", path: "b.txt", options: {} });
    await flush();
    t.app.storeFor("p1").getState().edit("b.txt", "more");
    t.ipc.documentsWindowClose.mockClear();
    t.state("p2", { closeAsked: 2 });
    await flush();
    await t.app.storeFor("p1").getState().answerClose("cancel");
    await flush();
    expect(t.ipc.documentsWindowClose).not.toHaveBeenCalled();
  });

  it("closing while a command runs in its terminal asks as the main window does; Close anyway ends it (TASK-000117)", async () => {
    const t = setup();
    await flush();
    t.state("p1");
    // p2's shell runs a command; p1's is at its prompt.
    const running: SessionStatus[] = [
      { sessionId: "d1", foreground: "shell", cwd: ".", claude: null },
      { sessionId: "d2", foreground: "other", cwd: "src", claude: null },
    ];
    t.ipc.documentsTerminalStatus.mockImplementation(async (ids) =>
      running.filter((s) => ids.includes(s.sessionId)),
    );
    const stop1 = t.app.terminalStatus.watch("d1", () => {}, { projectId: "p1", role: "personal" });
    const stop2 = t.app.terminalStatus.watch("d2", () => {}, { projectId: "p2", role: "personal" });
    t.state("p1", { closeAsked: 1 });
    await flush();
    await flush();
    expect(t.app.closeQuestion.getState().question).toEqual({
      kind: "jobs",
      window: true,
      subject: "the Documents window",
      items: [{ projectId: "p2", project: "two", role: "documents", claude: false }],
    });
    // Cancel keeps everything.
    t.app.closeQuestion.getState().answer("cancel");
    await flush();
    expect(t.ipc.documentsWindowClose).not.toHaveBeenCalled();
    expect(t.app.closeQuestion.getState().question).toBeNull();
    // Close anyway: the window closes, telling the backend the end of the command was confirmed.
    t.state("p1", { closeAsked: 2 });
    await flush();
    await flush();
    t.app.closeQuestion.getState().answer("close");
    await flush();
    await flush();
    expect(t.ipc.documentsWindowClose).toHaveBeenCalledWith(true);
    // Idle shells: it closes without asking.
    t.ipc.documentsWindowClose.mockClear();
    running[1] = { sessionId: "d2", foreground: "shell", cwd: "src", claude: null };
    t.state("p1", { closeAsked: 3 });
    await flush();
    await flush();
    expect(t.app.closeQuestion.getState().question).toBeNull();
    expect(t.ipc.documentsWindowClose).toHaveBeenCalledWith(false);
    stop1();
    stop2();
  });
});
