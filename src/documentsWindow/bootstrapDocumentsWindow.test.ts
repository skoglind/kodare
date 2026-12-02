// TASK-000090: the Documents window's composition root against a fake backend — the main window's open requests and
// hand-overs, the tabs report, one place at a time, the hand-back before a project closes, file sync and the close
// question.
import { describe, expect, it, vi } from "vitest";
import type {
  Baseline,
  DocumentsWindowEvent,
  EffectiveSettings,
  FileContent,
  WatchBatch,
  WindowTab,
  WriteOutcome,
} from "../ipc/types";
import * as D from "../state/documents";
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
    documentsWindowClose: vi.fn(async () => {}),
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
});
