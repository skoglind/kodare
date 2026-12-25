import { effectiveSettings } from "../test/settingsFixtures";
import { describe, expect, it, vi } from "vitest";
import type { Baseline, DocumentsWindowEvent, FileContent, WriteOutcome } from "../ipc/types";
import { isTrusted } from "../state/projectTrust";
import { tabView } from "../state/viewState";
import { bootstrapDocumentsWindow, type DocumentsWindowIpc } from "./bootstrapDocumentsWindow";
import { flush } from "../test/flush";

const base = (size: number): Baseline => ({ mtimeNs: String(size), size, sha256: `h${size}` });

function setup(over: Record<string, unknown> = {}) {
  const disk: Record<string, string> = { "a.txt": "one", "b.txt": "two" };
  let onEvent: (e: DocumentsWindowEvent) => void = () => {};
  const ipc = {
    settingsLoad: vi.fn(async () => ({
      settings: effectiveSettings(),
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
    documentsWindowWatchListen: vi.fn(async () => {}),
    documentsWindowTabs: vi.fn(async () => {}),
    documentsWindowToMain: vi.fn(async (_p: string, _b: unknown) => {}),
    documentsWindowReturned: vi.fn(async (_seq: number, _docs: unknown[]) => {}),
    documentsWindowOptionsSet: vi.fn(async () => {}),
    documentsWindowClose: vi.fn(async () => {}),
    sideWindowCloseHeard: vi.fn(async () => {}),
    ...over,
  };
  const app = bootstrapDocumentsWindow(ipc as unknown as DocumentsWindowIpc);
  const state = (active: string) =>
    onEvent({
      kind: "state",
      projects: [{ id: "p1", name: "one", root: "/one", agent: "claude" }],
      active,
      panelTabs: {},
      alwaysOnTop: false,
      closeAsked: 0,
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
    event: (e: DocumentsWindowEvent) => onEvent(e),
  };
}

describe("the Documents window's composition", () => {
  it("a trusted project is known as trusted, and a revoke stops its pages at once", async () => {
    let trusted = true;
    let answered = Promise.resolve();
    const t = setup({
      projectTrustStatus: vi.fn(async () => {
        await answered;
        return { trusted, root: "/one" };
      }),
    });
    await flush();
    t.state("p1");
    await flush();
    const known = () => isTrusted(t.app.services.trust!.getState().byProject.p1);
    expect(known()).toBe(true);
    const page = tabView("p1", "a.html");
    page.pageRun = "v1";
    trusted = false;
    // Whatever the backend answers later, or if it never does.
    answered = new Promise(() => undefined);
    t.event({ kind: "trust", projectId: "p1", trusted: false });
    expect(known()).toBe(false);
    expect(page.pageRun).toBeUndefined();
    trusted = true;
    answered = Promise.resolve();
    t.event({ kind: "trust", projectId: "p1", trusted: true });
    await flush();
    expect(known()).toBe(true);
    t.event({ kind: "trust", projectId: "gone", trusted: true });
    await flush();
    expect(t.app.services.trust!.getState().byProject.gone).toBeUndefined();
  });

  it("a document that would not parse when handed back stays in the window and is reported", async () => {
    const t = setup();
    await flush();
    t.state("p1");
    const long = `${"x".repeat(1100)}.txt`;
    t.disk[long] = "one";
    t.message("p1", { kind: "open", path: "a.txt", options: {} });
    t.message("p1", { kind: "open", path: long, options: {} });
    await flush();
    t.app.storeFor("p1").getState().edit("a.txt", "good");
    t.app.storeFor("p1").getState().edit(long, "bad");
    t.ipc.documentsWindowReturned.mockResolvedValueOnce(true as never);
    t.event({ kind: "return", seq: 7, projectIds: ["p1"] });
    await flush();
    await flush();
    const [seq, sent] = t.ipc.documentsWindowReturned.mock.calls[0]!;
    expect(seq).toBe(7);
    expect(sent).toEqual([
      { projectId: "p1", doc: expect.objectContaining({ id: "a.txt" }) as unknown },
      { projectId: "p1", kept: long },
    ]);
    expect(t.docs("p1").map((d) => d.id)).toEqual([long]);
    expect(t.app.window.getState().notice?.text).toMatch(/could not be handed back to Kodare/);
  });
});
