// T-M5-02 — restoring tabs of the AI workspace outside the project: checked and reopened under their own root; an AI
// workspace that cannot be used now drops its tabs silently; a tab without a root restores as before.
import { describe, expect, it, vi } from "vitest";
import { IpcError, type FileContent, type FileStat, type RootKind } from "../ipc/types";
import * as D from "../state/documents";
import { createDocumentsStore } from "../state/documentsStore";
import type { ProjectStoreApi } from "../state/projectStore";
import { restoreDocuments } from "./documentsRestore";
import { createProjectSession } from "./projectSession";
import { viewsOf } from "../ui/documents/viewState";

function setup(tabs: { path: string; mode: string; scrollTop: number; root?: string }[]) {
  const store = {
    getState: () => ({
      projects: [
        {
          id: "p1",
          name: "proj",
          state: { documents: { tabs, active: tabs.length - 1 }, quickOpen: { recents: [] } },
        },
      ],
    }),
  } as unknown as ProjectStoreApi;
  const fsReadFile = vi.fn(async (): Promise<FileContent> => ({
    kind: "text",
    text: "x",
    editable: true,
    baseline: { mtimeNs: "1", size: 1, sha256: "h" },
  }));
  const docs = createDocumentsStore("p1", { fsReadFile, fsWriteFile: vi.fn() }, vi.fn());
  const session = createProjectSession("p1", docs);
  const notify = vi.fn();
  return { store, docs, session, notify };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const file: FileStat = { kind: "file", size: 1, mtimeNs: "1" };

describe("restoring AI-workspace tabs (T-M5-02)", () => {
  it("checks and reopens each tab under its own root; the same path twice is two tabs", async () => {
    const { store, docs, session, notify } = setup([
      { path: "notes.md", mode: "edit", scrollTop: 0 },
      { path: "notes.md", mode: "edit", scrollTop: 40, root: "aiWorkspace" },
    ]);
    const fsStat = vi.fn(async (_id: string, _path: string, _root?: RootKind) => file);
    const done = vi.fn();
    restoreDocuments({ ipc: { fsStat }, store, notify, done }, session);
    await flush();
    await flush();
    expect(fsStat.mock.calls).toEqual([
      ["p1", "notes.md"],
      ["p1", "notes.md", "aiWorkspace"],
    ]);
    const ai = D.fileDocId("notes.md", "aiWorkspace");
    expect(docs.getState().docs.map((d) => [d.id, d.root])).toEqual([
      ["notes.md", "project"],
      [ai, "aiWorkspace"],
    ]);
    expect(docs.getState().activeId).toBe(ai);
    expect(docs.getState().docs[1]!.scrollTop).toBe(40);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("drops the tabs of an AI workspace that cannot be used now, without a notice", async () => {
    const { store, docs, session, notify } = setup([
      { path: "a.md", mode: "edit", scrollTop: 0 },
      { path: "notes.md", mode: "edit", scrollTop: 0, root: "aiWorkspace" },
    ]);
    const fsStat = vi.fn(async (_id: string, _path: string, root?: RootKind) => {
      if (root === "aiWorkspace")
        throw new IpcError("Unavailable", "the AI workspace /x has not been confirmed yet");
      return file;
    });
    restoreDocuments({ ipc: { fsStat }, store, notify, done: vi.fn() }, session);
    await flush();
    await flush();
    expect(docs.getState().docs.map((d) => d.id)).toEqual(["a.md"]);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("restoring remote views (T-INV-64, DOC-12)", () => {
  it("a pull-request tab, like a Jira issue, is reopened held until the user loads it (D-098, F-M11-S-03)", async () => {
    const { store, docs, session, notify } = setup([
      { path: "", view: "github:octo/kodare#12", mode: "view", scrollTop: 0 },
      { path: "", view: "jira:ABC-7", mode: "view", scrollTop: 0 },
    ] as never);
    const fsStat = vi.fn(async () => file);
    restoreDocuments({ ipc: { fsStat }, store, notify, done: vi.fn() }, session);
    await flush();
    await flush();
    expect(docs.getState().docs.map((d) => d.id)).toEqual([
      D.viewTabId("github:octo/kodare#12"),
      D.viewTabId("jira:ABC-7"),
    ]);
    expect(fsStat).not.toHaveBeenCalled();
    const held = viewsOf("p1").heldPages;
    expect(held.has("view:github:octo/kodare#12")).toBe(true);
    expect(held.has("view:jira:ABC-7")).toBe(true);
  });
});
