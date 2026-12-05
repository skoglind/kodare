// F-M2-A-06 / F-M2-T-04 — the composition root: start-up order and the close flush.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USAGE_HOOK_MOVED } from "./widgets/claude/ClaudeWidget";
import { bootstrap } from "./bootstrap";
import { REFRESH_HINT } from "./session/watching";
import * as D from "./state/documents";
import type { Ipc } from "./ipc/commands";
import type {
  AppState,
  EffectiveSettings,
  InboxMainEvent,
  ProjectState,
  SharedConfig,
} from "./ipc/types";
import { editorPrefsStore } from "./ui/documents/editorPrefs";
import { opened, projectState } from "./test/fixtures";
import { INBOX_WINDOW_DEFAULT } from "./test/inboxFixtures";

const SETTINGS: EffectiveSettings = {
  terminal: {
    fontSize: 20,
    scrollback: 5000,
    shell: null,
    prompt: "> ",
    focusReturn: true,
    fontFamily: "",
    cursorStyle: "block",
    cursorBlink: true,
  },
  explorer: { exclude: [], showExcluded: false, showKodareFolder: false },
  search: { includeIgnored: false },
  aiWorkspace: { defaultDirectory: "workspace", projectDirectory: null },
  claude: {
    autoStart: true,
    autoInstall: true,
    path: null,
    args: [],
    argsEditable: true,
    resumeFromWorklog: true,
    pollSeconds: 15,
    pollUnfocusedSeconds: 60,
    notifyWaiting: false,
    followTheme: true,
    models: ["default", "opus", "sonnet", "haiku", "fable"],
    efforts: ["low", "medium", "high", "xhigh", "max", "auto"],
  },
  workspace: {
    widgets: [],
    agents: { max: 10, showCompleted: false },
    github: { notifications: true, showOwner: true, repos: null },
  },
  jira: {
    url: null,
    email: null,
    statusCategories: ["To Do", "In Progress"],
    projects: [],
    refreshMinutes: 5,
  },
  keyboard: { shortcuts: {} },
  documents: {
    keepDrafts: false,
    fontFamily: "",
    fontSize: 13,
    defaultMode: "view",
    tabWidth: 4,
    inlineBlame: true,
  },
  appearance: { theme: "dark", zoom: 100 },
  updates: { check: false },
  integration: { autoInstall: false },
  rendering: { safe: false },
  decisions: { archiveAfterDays: 30, tellClaude: true },
  tasks: { archiveAfterDays: 30 },
};
const APP: AppState = {
  version: 1,
  projects: [],
  active: null,
  window: { width: 1400, height: 900, maximized: false, fullscreen: false },
  recent: [],
  inbox: INBOX_WINDOW_DEFAULT,
  tasksWindow: INBOX_WINDOW_DEFAULT,
  documentsWindow: INBOX_WINDOW_DEFAULT,
  guideSeen: true,
};

/** A fake backend; `calls` records the order of the calls that matter here. */
function fakeIpc() {
  const calls: string[] = [];
  let onClose: (reason: "user" | "sessionEnd") => void = () => undefined;
  let settingsDone: (v: { settings: EffectiveSettings; notices: string[] }) => void = () =>
    undefined;
  const ipc = {
    projectOpen: vi.fn(async (path: string) => opened("p1", path)),
    projectSave: vi.fn(async () => void calls.push("projectSave")),
    projectClose: vi.fn(async () => undefined),
    appStateLoad: vi.fn(async () => ({ state: APP, notices: [], homes: [] })),
    appStateSave: vi.fn(async () => void calls.push("appStateSave")),
    settingsLoad: vi.fn(
      () =>
        new Promise<{ settings: EffectiveSettings; notices: string[] }>((r) => (settingsDone = r)),
    ),
    settingsSetFontSize: vi.fn(async (size: number) => void calls.push(`font ${size}`)),
    windowCloseListen: vi.fn(async (cb: typeof onClose) => void (onClose = cb)),
    dropListen: vi.fn(async () => undefined),
    watchListen: vi.fn(async () => undefined),
    // The Documents window (TASK-000090): none open here.
    documentsWindowMainListen: vi.fn(async () => undefined),
    documentsWindowPanelTabs: vi.fn(async () => undefined),
    documentsWindowReturn: vi.fn(async () => []),
    documentsWindowSend: vi.fn(async () => undefined),
    documentsWindowOpen: vi.fn(async () => undefined),
    watchSet: vi.fn(async () => undefined),
    windowCloseReady: vi.fn(async () => void calls.push("closeReady")),
    windowCloseHold: vi.fn(async (hold: boolean) => (calls.push(hold ? "hold" : "release"), true)),
    windowCloseCancel: vi.fn(async () => void calls.push("cancel")),
    cliListen: vi.fn(async () => undefined),
    ptySpawn: vi.fn(),
    ptyWrite: vi.fn(),
    ptyWriteBinary: vi.fn(),
    ptyResize: vi.fn(),
    ptyKill: vi.fn(),
    ptyBusy: vi.fn(),
    ptyCwd: vi.fn(),
    ptyStatus: vi.fn(async () => []),
    ptyDocumentsStatus: vi.fn(async () => []),
    worklogEnsure: vi.fn(async () => ({ dir: "workspace/worklog", created: [] })),
    projectTrustStatus: vi.fn(async () => ({ trusted: false, root: "/p" })),
    projectTrustSet: vi.fn(async (_id: string, trusted: boolean) => ({ trusted, root: "/p" })),
    clipboardRead: vi.fn(),
    clipboardWrite: vi.fn(),
    draftsWrite: vi.fn(
      async (_id: string, d: { key: string }) => void calls.push(`draft ${d.key}`),
    ),
    draftsList: vi.fn(async () => []),
    draftsDelete: vi.fn(async (_id: string, key: string) => void calls.push(`draft gone ${key}`)),
    draftsClear: vi.fn(async () => void calls.push("drafts cleared")),
    runUnsavedLost: vi.fn(async (n: number) => void calls.push(`lost ${n}`)),
  } as unknown as Ipc;
  return {
    ipc,
    calls,
    close: () => onClose("user"),
    sessionEnd: () => onClose("sessionEnd"),
    loadSettings: (notices: string[] = [], settings: EffectiveSettings = SETTINGS) =>
      settingsDone({ settings, notices }),
  };
}

const native = { pickDirectory: vi.fn(async () => null), toggleFullscreen: vi.fn(async () => {}) };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("bootstrap", () => {
  it("applies the loaded terminal settings and only then accepts font size steps", async () => {
    const f = fakeIpc();
    const app = bootstrap(f.ipc, native);
    app.services.adjustFontSize(1); // before the settings are loaded: ignored
    expect(app.terminalSettings.getState().fontSize).toBe(13);
    f.loadSettings(["settings notice"]);
    await app.ready;
    expect(app.terminalSettings.getState()).toEqual({ fontSize: 20, scrollback: 5000 });
    expect(app.store.getState().notices.map((n) => n.text)).toContain("settings notice");
    // The whole global settings, for the Workspace panel and the Settings view (T-M9-02).
    expect(app.globalSettings.getState().settings).toEqual(SETTINGS);
    app.services.adjustFontSize(1);
    expect(app.terminalSettings.getState().fontSize).toBe(21);
  });

  it("restores the session before listening for command-line folders", async () => {
    const f = fakeIpc();
    const app = bootstrap(f.ipc, native);
    f.loadSettings();
    await app.ready;
    const order = [
      vi.mocked(f.ipc.appStateLoad).mock.invocationCallOrder[0]!,
      vi.mocked(f.ipc.cliListen).mock.invocationCallOrder[0]!,
    ];
    expect(order[0]).toBeLessThan(order[1]!);
  });

  it("a close request writes the pending font size and registered work, then project and app state, then closes", async () => {
    const f = fakeIpc();
    const app = bootstrap(f.ipc, native);
    f.loadSettings();
    await app.ready;
    const extra = vi.fn(async () => void f.calls.push("extra flush"));
    app.onBeforeClose(extra);
    const id = (await app.store.getState().open("/a"))!;
    app.store.getState().updateLayout(id, (l) => ({ ...l, explorerWidth: 300 }));
    app.services.adjustFontSize(-1); // pending (500 ms debounce)
    f.calls.length = 0;
    f.close();
    await vi.runAllTimersAsync();
    expect(f.calls.at(-1)).toBe("closeReady");
    expect(f.calls).toContain("font 19");
    expect(f.calls).toContain("extra flush");
    expect(f.calls).toContain("projectSave");
    expect(f.calls.indexOf("font 19")).toBeLessThan(f.calls.indexOf("projectSave"));
  });

  it("a failed settings load is reported and font steps still work (from the defaults)", async () => {
    const f = fakeIpc();
    vi.mocked(f.ipc.settingsLoad).mockRejectedValueOnce({ kind: "Io", message: "unreadable" });
    const app = bootstrap(f.ipc, native);
    await app.ready;
    expect(app.store.getState().notices.map((n) => n.text)).toContain(
      "Could not load the settings: unreadable",
    );
    app.services.adjustFontSize(1);
    expect(app.terminalSettings.getState().fontSize).toBe(14);
  });
});

describe("bootstrap usage hook check (WB-05, TASK-000003)", () => {
  const status = (over: Record<string, unknown>) => ({
    path: "/h/.claude/settings.json",
    note: null,
    backupDir: null,
    installed: false,
    otherPath: false,
    restores: null,
    recordMissing: false,
    current: null,
    proposed: "{}",
    version: null,
    problem: null,
    ...over,
  });

  it("warns once at start when the hook names a Kodare that is no longer there", async () => {
    const f = fakeIpc();
    const statuslineStatus = vi.fn(async () => status({ otherPath: true }));
    const app = bootstrap({ ...f.ipc, statuslineStatus } as never, native);
    await vi.advanceTimersByTimeAsync(0);
    expect(statuslineStatus).toHaveBeenCalledTimes(1);
    const notice = app.store.getState().notices.find((n) => n.text === USAGE_HOOK_MOVED);
    expect(notice?.level).toBe("warning");
  });

  it("says nothing when the hook is this Kodare's, not installed, or the check fails", async () => {
    for (const statuslineStatus of [
      vi.fn(async () => status({ installed: true })),
      vi.fn(async () => status({})),
      vi.fn(async () => Promise.reject(new Error("no"))),
    ]) {
      const f = fakeIpc();
      const app = bootstrap({ ...f.ipc, statuslineStatus } as never, native);
      await vi.advanceTimersByTimeAsync(0);
      expect(app.store.getState().notices.map((n) => n.text)).not.toContain(USAGE_HOOK_MOVED);
    }
  });
});

describe("bootstrap drops (F-T-M3-03-04)", () => {
  it("discards a drop no Explorer takes and says where to drop", async () => {
    const f = fakeIpc();
    let send: (m: unknown) => void = () => undefined;
    const dropDiscard = vi.fn(async () => undefined);
    const ipc = {
      ...f.ipc,
      dropListen: vi.fn(async (cb: (m: unknown) => void) => void (send = cb)),
      dropDiscard,
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    send({ drop: { token: "t", names: ["a"], position: { x: 0, y: 0 } } });
    expect(dropDiscard).toHaveBeenCalledWith("t");
    expect(app.store.getState().notices.map((n) => n.text)).toContain(
      "To copy files into the project, drop them onto a folder in the Explorer.",
    );
  });
});

describe("bootstrap search hits (AC-M3-39)", () => {
  const hit = {
    path: "src/a.md",
    line: 4,
    column: [2, 8] as [number, number],
    snippet: "x",
    highlights: [],
    cutStart: false,
    cutEnd: false,
  };

  it("opens the file in a text mode at the line and shows Documents", async () => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      fsStat: vi.fn(async () => ({ kind: "file", size: 1, mtimeNs: "1" })),
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "a\n", editable: true, baseline: {} })),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    app.store.getState().updateLayout("p1", (l) => ({ ...l, documentsVisible: false }));
    app.explorer.openHit("p1", hit);
    await vi.advanceTimersByTimeAsync(0);
    const docs = app.documents.storeFor("p1").getState();
    expect(docs.docs[0]).toMatchObject({
      path: "src/a.md",
      mode: "edit",
      goto: { line: 4, range: [2, 8] },
    });
    const project = app.store.getState().projects.find((p) => p.id === "p1")!;
    expect(project.state.layout.documentsVisible).toBe(true);
  });

  it("a file deleted since the search says so instead of opening", async () => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      fsStat: vi.fn(async () => {
        throw { kind: "NotFound", message: "src/a.md does not exist" };
      }),
      fsReadFile: vi.fn(),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    app.explorer.openHit("p1", hit);
    await vi.advanceTimersByTimeAsync(0);
    expect(app.store.getState().notices.map((n) => n.text)).toContain(
      "File no longer exists: src/a.md",
    );
    expect(ipc.fsReadFile).not.toHaveBeenCalled();
    expect(app.documents.storeFor("p1").getState().docs).toHaveLength(0);
  });
});

describe("bootstrap task documents (T-TASK-e)", () => {
  it("a card of the Tasks window opens the task's document in its project and shows Documents", async () => {
    const f = fakeIpc();
    let push: (e: InboxMainEvent) => void = () => undefined;
    const ipc = {
      ...f.ipc,
      inboxMainListen: vi.fn(async (on: (e: InboxMainEvent) => void) => void (push = on)),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    app.store.getState().updateLayout("p1", (l) => ({ ...l, documentsVisible: false }));
    push({ kind: "openTask", projectId: "p1", taskId: "TASK-000002" });
    // Not a task ID, or not an open project: nothing.
    push({ kind: "openTask", projectId: "p1", taskId: "../x" });
    push({ kind: "openTask", projectId: "gone", taskId: "TASK-000003" });
    const docs = app.documents.storeFor("p1").getState();
    expect(docs.docs.map((d) => d.id)).toEqual([D.viewTabId(D.taskViewOf("TASK-000002"))]);
    expect(docs.activeId).toBe(D.viewTabId("task:TASK-000002"));
    const project = app.store.getState().projects.find((p) => p.id === "p1")!;
    expect(project.state.layout.documentsVisible).toBe(true);
  });
});

describe("bootstrap quick open (AC-M3-42, D-038)", () => {
  const setup = async () => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      fsListFiles: vi.fn(async () => ({ files: ["a.md", "src/b.rs"], limited: false })),
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      fsStat: vi.fn(async (_id: string, path: string) => {
        if (path === "gone.md") throw { kind: "NotFound", message: "not found" };
        return { kind: "file", size: 1, mtimeNs: "1" };
      }),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    return { app, ipc };
  };

  it("a reveal shows the Files tab; the global settings reach the settings store (T-M9-02)", async () => {
    const { app } = await setup();
    app.store.getState().setLeftTab("p1", "workspace");
    app.services.quickOpen!.choose("p1", "a.md", null);
    await vi.advanceTimersByTimeAsync(0);
    expect(app.store.getState().projects[0]!.state.workspace.tab).toBe("files");
    expect(app.workspace.settings).toBe(app.globalSettings);
  });

  it("lists files with the Explorer filter and keeps the last list", async () => {
    const { app, ipc } = await setup();
    // SET-01: the global "Show excluded files", not a stale project.json field.
    app.store.getState().updateExplorer("p1", (e) => ({ ...e, showExcluded: true }));
    const q = app.services.quickOpen!;
    expect(q.last("p1")).toBeNull();
    await q.refresh("p1");
    expect(ipc.fsListFiles).toHaveBeenLastCalledWith("p1", false);
    app.globalSettings.setState({
      settings: { ...SETTINGS, explorer: { ...SETTINGS.explorer, showExcluded: true } },
    });
    await q.refresh("p1");
    expect(ipc.fsListFiles).toHaveBeenLastCalledWith("p1", true);
    expect(q.last("p1")?.files).toEqual(["a.md", "src/b.rs"]);
  });

  it("choosing shows both panels, opens at the line, remembers it as recent and reveals it once the Explorer listens", async () => {
    const { app } = await setup();
    app.store
      .getState()
      .updateLayout("p1", (l) => ({ ...l, explorerVisible: false, documentsVisible: false }));
    const q = app.services.quickOpen!;
    q.choose("p1", "src/b.rs", 7);
    await vi.advanceTimersByTimeAsync(0);
    const layout = app.store.getState().projects.find((p) => p.id === "p1")!.state.layout;
    expect([layout.explorerVisible, layout.documentsVisible]).toEqual([true, true]);
    expect(app.documents.storeFor("p1").getState().docs[0]).toMatchObject({
      path: "src/b.rs",
      goto: { line: 7 },
    });
    expect(q.recents("p1")).toEqual(["src/b.rs"]);
    // The Explorer was hidden: the reveal waits for its panel.
    const seen: string[] = [];
    const stop = app.explorer.reveals!.subscribe("p1", (p) => seen.push(p));
    expect(seen).toEqual(["src/b.rs"]);
    q.choose("p1", "a.md", null);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(["src/b.rs", "a.md"]);
    expect(q.recents("p1")).toEqual(["a.md", "src/b.rs"]);
    // Recents follow a rename (F-T-M3-12-15).
    app.explorer.pathMoved("p1", "src", "lib");
    expect(q.recents("p1")).toEqual(["a.md", "lib/b.rs"]);
    stop();
  });

  it("a file gone since the list was made is reported, not opened or revealed (F-T-M3-12-11)", async () => {
    const { app } = await setup();
    const seen: string[] = [];
    app.explorer.reveals!.subscribe("p1", (p) => seen.push(p));
    app.services.quickOpen!.choose("p1", "gone.md", null);
    await vi.advanceTimersByTimeAsync(0);
    expect(app.store.getState().notices.map((n) => n.text)).toContain(
      "File no longer exists: gone.md",
    );
    expect(seen).toEqual([]);
    expect(app.documents.storeFor("p1").getState().docs).toHaveLength(0);
  });

  it("a list arriving after its project closed is not kept (F-T-M3-12-15)", async () => {
    const { app, ipc } = await setup();
    let resolve: (v: unknown) => void = () => undefined;
    ipc.fsListFiles.mockImplementationOnce(() => new Promise((r) => (resolve = r)) as never);
    const pending = app.services.quickOpen!.refresh("p1");
    await app.store.getState().close("p1");
    resolve({ files: ["late.md"], limited: false });
    await pending;
    expect(app.services.quickOpen!.last("p1")).toBeNull();
  });
});

describe("bootstrap restores documents and recents (AC-M3-27)", () => {
  const setup = async (state: Partial<ProjectState>) => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      projectOpen: vi.fn(async (path: string) =>
        opened("p1", path, { state: projectState(state) }),
      ),
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      fsStat: vi.fn(async (_id: string, path: string) => {
        if (path === "gone.md") throw { kind: "NotFound", message: "not found" };
        if (path === "out.md") throw { kind: "OutsideRoot", message: "outside" };
        return { kind: "file", size: 1, mtimeNs: "1" };
      }),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    await vi.advanceTimersByTimeAsync(0);
    const saved = () => app.store.getState().projects.find((p) => p.id === "p1")!.state;
    return { app, ipc, saved };
  };

  it("reopens the saved tabs with mode, scroll and the active tab; missing files are dropped with a notice, refused paths silently", async () => {
    const { app, ipc, saved } = await setup({
      documents: {
        tabs: [
          { path: "a.md", mode: "edit", scrollTop: 40 },
          { path: "gone.md", mode: "view", scrollTop: 0 },
          { path: "../x.md", mode: "view", scrollTop: 0 },
          { path: "out.md", mode: "view", scrollTop: 0 },
          { path: "b.rs", mode: "view", scrollTop: 0 },
        ],
        active: 0,
      },
    });
    const docs = app.documents.storeFor("p1").getState();
    expect(docs.docs.map((d) => [d.path, d.mode, d.scrollTop])).toEqual([
      ["a.md", "edit", 40],
      ["b.rs", "view", 0],
    ]);
    expect(docs.activeId).toBe("a.md");
    expect(ipc.fsStat).not.toHaveBeenCalledWith("p1", "../x.md"); // never tried (REQ-SEC-04)
    expect(app.store.getState().notices.map((n) => n.text)).toContain(
      "p: closed tabs of files that no longer exist: gone.md",
    );
    // What is saved now: the restored tabs only.
    expect(saved().documents).toEqual({
      tabs: [
        { path: "a.md", mode: "edit", scrollTop: 40 },
        { path: "b.rs", mode: "view", scrollTop: 0 },
      ],
      active: 0,
    });
  });

  it("reads only the active restored tab; the others when first shown (F-T-M3-13-06)", async () => {
    const { app, ipc } = await setup({
      documents: {
        tabs: [
          { path: "a.md", mode: "view", scrollTop: 0 },
          { path: "b.rs", mode: "view", scrollTop: 0 },
          { path: "c.ts", mode: "view", scrollTop: 0 },
        ],
        active: 1,
      },
    });
    const reads = () => (ipc.fsReadFile.mock.calls as unknown as string[][]).map((c) => c[1]);
    expect(reads()).toEqual(["b.rs"]);
    app.documents.storeFor("p1").getState().activate("c.ts");
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual(["b.rs", "c.ts"]);
  });

  it("a file the user opens while the restore runs stays active and counts as recent (F-T-M3-13-03)", async () => {
    const f = fakeIpc();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const ipc = {
      ...f.ipc,
      projectOpen: vi.fn(async (path: string) =>
        opened("p1", path, {
          state: projectState({
            documents: { tabs: [{ path: "a.md", mode: "view", scrollTop: 0 }], active: 0 },
          }),
        }),
      ),
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      fsStat: vi.fn(async () => {
        await gate;
        return { kind: "file", size: 1, mtimeNs: "1" };
      }),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    app.documents.storeFor("p1").getState().open("user.ts");
    release();
    await vi.advanceTimersByTimeAsync(0);
    const docs = app.documents.storeFor("p1").getState();
    expect(docs.activeId).toBe("user.ts");
    expect(docs.docs.map((d) => d.path)).toEqual(["user.ts", "a.md"]);
    expect(app.services.quickOpen!.recents("p1")).toEqual(["user.ts"]);
  });

  it("restores one preview tab at most; a file previewed during the restore is kept and read (F-T-M4-10-01)", async () => {
    // Hand-edited: two preview tabs, the active one the first. Only the last keeps the flag; the active one is read.
    const { app, ipc } = await setup({
      documents: {
        tabs: [
          { path: "a.md", mode: "view", scrollTop: 0, preview: true },
          { path: "b.rs", mode: "view", scrollTop: 0, preview: true },
        ],
        active: 0,
      },
    });
    const docs = app.documents.storeFor("p1").getState();
    expect(docs.docs.map((d) => [d.path, d.preview])).toEqual([
      ["a.md", false],
      ["b.rs", true],
    ]);
    expect(docs.activeId).toBe("a.md");
    expect((ipc.fsReadFile.mock.calls as unknown as string[][]).map((c) => c[1])).toEqual(["a.md"]);
  });

  it("a preview opened while the restore runs is not replaced by a saved preview tab (F-T-M4-10-01)", async () => {
    const f = fakeIpc();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const ipc = {
      ...f.ipc,
      projectOpen: vi.fn(async (path: string) =>
        opened("p1", path, {
          state: projectState({
            documents: {
              tabs: [{ path: "a.md", mode: "view", scrollTop: 0, preview: true }],
              active: 0,
            },
          }),
        }),
      ),
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      fsStat: vi.fn(async () => {
        await gate;
        return { kind: "file", size: 1, mtimeNs: "1" };
      }),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    app.documents.storeFor("p1").getState().open("user.ts", { preview: true });
    release();
    await vi.advanceTimersByTimeAsync(0);
    const docs = app.documents.storeFor("p1").getState();
    expect(docs.docs.map((d) => [d.path, d.preview])).toEqual([
      ["user.ts", true],
      ["a.md", false],
    ]);
    expect(docs.activeId).toBe("user.ts");
  });

  it("closing a project with an unsaved document asks once; Discard closes and keeps its tabs in project.json (AC-M4-11, F-T-M3-13-01)", async () => {
    const { app, saved } = await setup({});
    const docs = app.documents.storeFor("p1");
    docs.getState().open("a.md");
    docs.getState().open("b.ts");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("b.ts", "changed");
    const closing = app.services.confirmCloseProject!("p1");
    await vi.advanceTimersByTimeAsync(0);
    expect(app.closeFlow.store.getState().question).toMatchObject({
      kind: "unsaved",
      window: false,
      items: [{ projectId: "p1", id: "b.ts" }],
    });
    app.closeFlow.store.getState().answer("discard");
    expect(await closing).toBe(true);
    expect(saved().documents.tabs.map((t) => t.path)).toEqual(["a.md", "b.ts"]);
  });

  it("closing a project asks about a command running in its Documents-window terminal (TASK-000117)", async () => {
    const { app, ipc } = await setup({});
    vi.mocked(ipc.ptyDocumentsStatus).mockResolvedValue([
      { projectId: "p1", sessionId: "d1", foreground: "other", cwd: "src", claude: null },
    ] as never);
    const closing = app.services.confirmCloseProject!("p1");
    await vi.advanceTimersByTimeAsync(0);
    expect(ipc.ptyDocumentsStatus).toHaveBeenCalledWith(["p1"]);
    expect(app.closeFlow.store.getState().question).toMatchObject({
      kind: "jobs",
      window: false,
      items: [{ projectId: "p1", role: "documents", claude: false }],
    });
    app.closeFlow.store.getState().answer("cancel");
    expect(await closing).toBe(false);
    // Idle there: nothing to ask.
    vi.mocked(ipc.ptyDocumentsStatus).mockResolvedValue([
      { projectId: "p1", sessionId: "d1", foreground: "shell", cwd: "src", claude: null },
    ] as never);
    expect(await app.services.confirmCloseProject!("p1")).toBe(true);
  });

  it("saves file tabs as they change, never untitled documents", async () => {
    const { app, saved } = await setup({});
    const docs = app.documents.storeFor("p1");
    docs.getState().open("c.ts");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().newUntitled();
    docs.getState().setScroll("c.ts", 12);
    expect(saved().documents).toEqual({
      tabs: [{ path: "c.ts", mode: "view", scrollTop: 12 }],
      active: null,
    });
  });

  it("restores plausible recents and saves new ones; the restore does not count as opening", async () => {
    const { app, saved } = await setup({
      quickOpen: { recents: ["r1.md", "/etc/passwd", "r2.md"] },
      documents: { tabs: [{ path: "a.md", mode: "view", scrollTop: 0 }], active: 0 },
    });
    expect(app.services.quickOpen!.recents("p1")).toEqual(["r1.md", "r2.md"]);
    app.documents.storeFor("p1").getState().open("c.ts");
    await vi.advanceTimersByTimeAsync(0);
    expect(saved().quickOpen.recents).toEqual(["c.ts", "r1.md", "r2.md"]);
  });
});

describe("bootstrap review fixes (M3 milestone)", () => {
  const twoProjects = async (state: Partial<ProjectState> = {}) => {
    const f = fakeIpc();
    let n = 0;
    const ipc = {
      ...f.ipc,
      projectOpen: vi.fn(async (path: string) =>
        opened(`p${++n}`, path, { state: projectState(state) }),
      ),
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      fsStat: vi.fn(async (_id: string, path: string) => {
        if (path === "io.md") throw { kind: "Io", message: "permission denied" };
        return { kind: "file", size: 1, mtimeNs: "1" };
      }),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    return { app, ipc, f };
  };

  it("closing a background project asks about its own documents only; Cancel keeps everything (AC-M4-11)", async () => {
    const { app } = await twoProjects();
    await app.store.getState().open("/a");
    await app.store.getState().open("/b"); // active
    const docs = app.documents.storeFor("p1");
    docs.getState().open("x.md");
    docs.getState().open("y.md");
    app.documents.storeFor("p2").getState().newUntitled();
    app.documents
      .storeFor("p2")
      .getState()
      .edit(app.documents.storeFor("p2").getState().docs[0]!.id, "z");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("x.md", "changed");
    const closing = app.services.confirmCloseProject!("p1");
    await vi.advanceTimersByTimeAsync(0);
    const question = app.closeFlow.store.getState().question!;
    expect(question.items.map((i) => i.projectId)).toEqual(["p1"]);
    app.closeFlow.store.getState().answer("cancel");
    expect(await closing).toBe(false);
    expect(docs.getState().docs.map((d) => d.id)).toEqual(["x.md", "y.md"]);
    expect(docs.getState().docs[0]!.text).toBe("changed");
  });

  it("restore: an unknown saved mode becomes the default; another error opens the tab; a close during the checks stops it (F-M3-T-05)", async () => {
    const { app } = await twoProjects({
      documents: {
        tabs: [
          { path: "a.rs", mode: "table", scrollTop: 0 },
          { path: "io.md", mode: "edit", scrollTop: 0 },
        ],
        active: 0,
      },
    });
    await app.store.getState().open("/a");
    await vi.advanceTimersByTimeAsync(0);
    const docs = app.documents.storeFor("p1").getState().docs;
    expect(docs.map((d) => [d.path, d.mode])).toEqual([
      ["a.rs", "view"],
      ["io.md", "edit"],
    ]);
  });

  it("restore: a project closed before the checks return gets nothing restored or saved (F-M3-T-05)", async () => {
    const f = fakeIpc();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const projectSave = vi.fn(async () => undefined);
    const ipc = {
      ...f.ipc,
      projectSave,
      projectOpen: vi.fn(async (path: string) =>
        opened("p1", path, {
          state: projectState({
            documents: { tabs: [{ path: "a.md", mode: "view", scrollTop: 0 }], active: 0 },
          }),
        }),
      ),
      fsReadFile: vi.fn(),
      fsStat: vi.fn(async () => {
        await gate;
        return { kind: "file", size: 1, mtimeNs: "1" };
      }),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    await app.store.getState().close("p1");
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ipc.fsReadFile).not.toHaveBeenCalled();
  });

  it("Ctrl+P keeps only the newest of two refreshes (F-M3-T-14)", async () => {
    const { app, ipc } = await twoProjects();
    await app.store.getState().open("/a");
    const resolvers: ((v: unknown) => void)[] = [];
    (ipc as unknown as { fsListFiles: unknown }).fsListFiles = vi.fn(
      () => new Promise((r) => resolvers.push(r)),
    );
    const app2 = app.services.quickOpen!;
    const older = app2.refresh("p1");
    const newer = app2.refresh("p1");
    resolvers[1]!({ files: ["new.md"], limited: false });
    await newer;
    resolvers[0]!({ files: ["old.md"], limited: false });
    await older;
    expect(app2.last("p1")?.files).toEqual(["new.md"]);
  });
});

describe("bootstrap watching (T-M4-03)", () => {
  it("sends each project's watch set (expanded folders, open files) and passes changes to the Explorer", async () => {
    const f = fakeIpc();
    let deliver: (b: unknown) => void = () => undefined;
    const watchSet = vi.fn(async () => 0);
    const ipc = {
      ...f.ipc,
      watchListen: vi.fn(async (cb: (b: unknown) => void) => void (deliver = cb)),
      watchSet,
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      fsStat: vi.fn(async () => ({ kind: "file", size: 1, mtimeNs: "1" })),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    app.store.getState().updateExplorer("p1", (e) => ({ ...e, expanded: ["src"] }));
    app.documents.storeFor("p1").getState().open("src/a.rs");
    await vi.advanceTimersByTimeAsync(150);
    expect(watchSet).toHaveBeenLastCalledWith("p1", ["", "src"], ["src/a.rs"]);
    const calls = watchSet.mock.calls.length;
    app.documents.storeFor("p1").getState().setScroll("src/a.rs", 3); // not a watch-set change
    await vi.advanceTimersByTimeAsync(150);
    expect(watchSet.mock.calls.length).toBe(calls);
    const dirs: string[] = [];
    app.explorer.changes!.subscribe("p1", (d) => dirs.push(d));
    deliver({
      projects: [{ id: "p1", paths: ["src/new.rs", "gone"] }],
      globalSettings: false,
      rescan: false,
    });
    expect(dirs.sort()).toEqual(["", "gone", "src", "src/new.rs"]);
    // Lost events: every listed folder is checked again (F-T-M4-02-04).
    dirs.length = 0;
    deliver({ projects: [], globalSettings: false, rescan: true });
    expect(dirs.sort()).toEqual(["", "src"]);
  });
});

describe("bootstrap watching: a file read before its watch began (F-M4-R-02)", () => {
  it("is checked against the disk once its watch is in place, and only then", async () => {
    const f = fakeIpc();
    let disk = "first\n";
    let resolveWatch: (n: number) => void = () => undefined;
    const ipc = {
      ...f.ipc,
      watchListen: vi.fn(async () => undefined),
      watchSet: vi.fn(() => new Promise<number>((r) => (resolveWatch = r))),
      fsReadFile: vi.fn(async () => ({
        kind: "text",
        text: disk,
        editable: true,
        baseline: { mtimeNs: String(disk.length), size: disk.length, sha256: disk },
      })),
      fsStat: vi.fn(async () => ({ kind: "file", size: 1, mtimeNs: "1" })),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    await vi.advanceTimersByTimeAsync(150);
    resolveWatch(0); // the project's first set (the root), no files
    await vi.advanceTimersByTimeAsync(0);
    const docs = app.documents.storeFor("p1");
    docs.getState().open("deep/a.txt"); // e.g. Ctrl+P: its folder is not watched yet
    await vi.advanceTimersByTimeAsync(0);
    expect(D.currentText(docs.getState().docs[0]!)).toBe("first\n");
    // Written after the read, before the watch: no event will come for it.
    disk = "second\n";
    await vi.advanceTimersByTimeAsync(150);
    expect(ipc.watchSet).toHaveBeenLastCalledWith("p1", [""], ["deep/a.txt"]);
    const reads = ipc.fsReadFile.mock.calls.length;
    resolveWatch(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(ipc.fsReadFile.mock.calls.length).toBe(reads + 1);
    expect(D.currentText(docs.getState().docs[0]!)).toBe("second\n");
  });
});

describe("bootstrap watching review fixes (F-T-M4-03-02, -03)", () => {
  const setup = async (watchSet: (...a: unknown[]) => Promise<number>) => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      watchSet: vi.fn(watchSet),
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    await vi.advanceTimersByTimeAsync(150);
    const notices = () => app.store.getState().notices.map((n) => n.text);
    return { app, ipc, notices };
  };

  it("untitled tabs are not watched; the limit notice comes once", async () => {
    const { app, ipc, notices } = await setup(async () => 2);
    app.documents.storeFor("p1").getState().newUntitled();
    app.documents.storeFor("p1").getState().open("a.md");
    await vi.advanceTimersByTimeAsync(150);
    expect(ipc.watchSet).toHaveBeenLastCalledWith("p1", [""], ["a.md"]);
    app.documents.storeFor("p1").getState().open("b.md");
    await vi.advanceTimersByTimeAsync(150);
    expect(notices().filter((n) => n.includes("cannot be watched"))).toHaveLength(1);
  });

  it("watching that keeps failing is said once (T-M4-07)", async () => {
    const { notices, ipc } = await setup(async () => {
      throw { kind: "Io", message: "busy" };
    });
    await vi.advanceTimersByTimeAsync(1600);
    expect(ipc.watchSet).toHaveBeenCalledTimes(2);
    expect(notices()).toEqual([`Changes on disk in p may not show: busy. ${REFRESH_HINT}`]);
  });

  it("watching unavailable: one notice; another failure is tried again once", async () => {
    let calls = 0;
    const { notices, ipc } = await setup(async () => {
      calls++;
      throw calls === 1
        ? { kind: "Io", message: "busy" }
        : { kind: "Unavailable", message: "no inotify" };
    });
    expect(notices()).toEqual([]); // the first failure is retried silently
    await vi.advanceTimersByTimeAsync(1600);
    expect(ipc.watchSet).toHaveBeenCalledTimes(2);
    expect(notices()).toContain(`Changes on disk will not be noticed: no inotify. ${REFRESH_HINT}`);
  });

  it("a project closing while its set is sent shows nothing", async () => {
    let reject: (e: unknown) => void = () => undefined;
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      watchSet: vi.fn(() => new Promise<number>((_, r) => (reject = r))),
      fsReadFile: vi.fn(),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    await vi.advanceTimersByTimeAsync(150);
    await app.store.getState().close("p1");
    reject({ kind: "UnknownProject", message: "gone" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(app.store.getState().notices).toEqual([]);
    expect(ipc.watchSet).toHaveBeenCalledTimes(1);
  });
});

describe("settings live reload (T-M4-05, AC-M4-08)", () => {
  type Loaded = {
    settings: EffectiveSettings;
    notices: string[];
    projectVersion?: string;
    shared?: SharedConfig | null;
  };
  const loaded = (
    terminal: Partial<EffectiveSettings["terminal"]> = {},
    exclude: string[] = [],
    notices: string[] = [],
  ): Loaded => ({
    settings: {
      ...SETTINGS,
      terminal: { ...SETTINGS.terminal, ...terminal },
      explorer: { exclude, showExcluded: false, showKodareFolder: false },
    },
    notices,
  });
  const setup = async (initialProject: Loaded = loaded()) => {
    const f = fakeIpc();
    let deliver: (b: unknown) => void = () => undefined;
    let global = loaded();
    let project = initialProject;
    const settingsLoad = vi.fn(async (id?: string) => (id ? project : global));
    const ipc = {
      ...f.ipc,
      settingsLoad,
      watchListen: vi.fn(async (cb: (b: unknown) => void) => void (deliver = cb)),
      watchSet: vi.fn(async () => 0),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    app.store.getState().updateExplorer("p1", (e) => ({ ...e, expanded: ["src"] }));
    await vi.advanceTimersByTimeAsync(150);
    const dirs: string[] = [];
    app.explorer.changes!.subscribe("p1", (d) => dirs.push(d));
    const notices = () => app.store.getState().notices.map((n) => n.text);
    const deliverBatch = async (
      b: Partial<{ projects: unknown[]; globalSettings: boolean; rescan: boolean }>,
    ) => {
      deliver({ projects: [], globalSettings: false, rescan: false, ...b });
      await vi.advanceTimersByTimeAsync(0);
    };
    return {
      app,
      ipc,
      deliver: deliverBatch,
      dirs,
      notices,
      setGlobal: (v: Loaded) => (global = v),
      setProject: (v: Loaded) => (project = v),
      settingsLoad,
    };
  };
  const projectChanged = { projects: [{ id: "p1", paths: [".kodare/settings.json"] }] };

  it("a changed global file is applied: terminal settings, new notices once; trees re-listed only for new excludes", async () => {
    const t = await setup();
    expect(t.app.terminalSettings.getState().fontSize).toBe(20);
    t.setGlobal(loaded({ fontSize: 16, scrollback: 900 }, [], ["kept"]));
    await t.deliver({ globalSettings: true });
    expect(t.app.terminalSettings.getState()).toMatchObject({ fontSize: 16, scrollback: 900 });
    expect(t.dirs).toEqual([]); // the excludes did not change (F-T-M4-05-10)
    // The same notice again (the app's own write of the file): not repeated.
    await t.deliver({ globalSettings: true });
    expect(t.notices().filter((n) => n === "kept")).toHaveLength(1);
    // New excludes: every tree is listed again.
    t.setGlobal(loaded({}, ["dist"]));
    await t.deliver({ globalSettings: true });
    expect(t.dirs.sort()).toEqual(["", "src"]);
  });

  it("project settings that cannot be read are said once, and the tree is listed again (F-M4-Q-02)", async () => {
    const t = await setup();
    t.settingsLoad.mockRejectedValue({ kind: "Io", message: "not allowed" });
    await t.deliver(projectChanged);
    await t.deliver(projectChanged);
    expect(t.notices().filter((n) => n.includes("Could not read the settings of p"))).toEqual([
      "Could not read the settings of p: not allowed",
    ]);
    expect(t.dirs).toContain("");
  });

  it("a font size this session has not written yet is not undone by a reload", async () => {
    const t = await setup();
    t.app.services.adjustFontSize(1); // scheduled, written after 500 ms
    const mine = t.app.terminalSettings.getState().fontSize;
    await t.deliver({ globalSettings: true });
    expect(t.app.terminalSettings.getState().fontSize).toBe(mine);
  });

  it("only the newest global read is applied (F-T-M4-05-05)", async () => {
    const t = await setup();
    let older: (v: Loaded) => void = () => undefined;
    t.settingsLoad.mockImplementationOnce(() => new Promise<Loaded>((r) => (older = r)));
    t.setGlobal(loaded({ fontSize: 16 }));
    await t.deliver({ globalSettings: true }); // pending
    await t.deliver({ globalSettings: true }); // newest: 16
    older(loaded({ fontSize: 14 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.app.terminalSettings.getState().fontSize).toBe(16);
  });

  it("a project's own settings are read when it opens and again when its file changes; forgotten on close (D-103)", async () => {
    const own = (showOwner: boolean, projectVersion: string): Loaded => ({
      ...loaded(),
      settings: {
        ...loaded().settings,
        workspace: {
          ...SETTINGS.workspace,
          github: { notifications: true, showOwner, repos: null },
        },
      },
      projectVersion,
    });
    const t = await setup(own(false, "a1"));
    expect(t.app.projectSettings.getState().byProject.p1).toMatchObject({
      github: { notifications: true, showOwner: false },
      version: "a1",
    });
    // The settings as the project sees them (D-109).
    expect(
      t.app.projectSettings.getState().byProject.p1?.settings?.workspace.github.showOwner,
    ).toBe(false);
    t.setProject(own(true, "a2"));
    await t.deliver(projectChanged);
    expect(t.app.projectSettings.getState().byProject.p1?.version).toBe("a2");
    expect(t.app.projectSettings.getState().byProject.p1?.github.showOwner).toBe(true);
    await t.app.store.getState().close("p1");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.app.projectSettings.getState().byProject.p1).toBeUndefined();
  });

  it("the editors follow the global indentation and each open project's own over it (TASK-000103)", async () => {
    const withIndent = (
      documents: { indentWith: "tabs" | null; tabWidth: number | null } | null,
    ): Loaded => ({
      ...loaded(),
      settings: {
        ...loaded().settings,
        documents: { ...SETTINGS.documents, indentWith: "spaces", tabWidth: 8 },
      },
      shared:
        documents === null
          ? null
          : {
              sources: {},
              movable: [],
              exclude: [],
              documents,
              gitignore: { state: "shared" },
              layout: null,
            },
    });
    const t = await setup(withIndent({ indentWith: "tabs", tabWidth: 3 }));
    try {
      t.setGlobal(withIndent(null));
      await t.deliver({ globalSettings: true });
      expect(editorPrefsStore.getState()).toMatchObject({ indentWith: "spaces", tabWidth: 8 });
      expect(editorPrefsStore.getState().projects.p1).toEqual({ indentWith: "tabs", tabWidth: 3 });
      t.setProject(withIndent({ indentWith: null, tabWidth: null }));
      await t.deliver(projectChanged);
      expect(editorPrefsStore.getState().projects.p1).toEqual({
        indentWith: null,
        tabWidth: null,
      });
      await t.app.store.getState().close("p1");
      await vi.advanceTimersByTimeAsync(0);
      expect(editorPrefsStore.getState().projects.p1).toBeUndefined();
    } finally {
      editorPrefsStore.setState({ indentWith: "auto", tabWidth: 4, projects: {} });
    }
  });

  it("a project's notices show when it opens; a changed file re-lists it when its excludes changed (F-T-M4-05-03)", async () => {
    const t = await setup(loaded({}, [], ["project problem"]));
    expect(t.notices()).toContain("project problem");
    t.setProject(loaded({}, ["dist"]));
    await t.deliver(projectChanged);
    expect(t.settingsLoad).toHaveBeenLastCalledWith("p1");
    expect(t.dirs).toContain("src");
    t.dirs.length = 0;
    await t.deliver(projectChanged); // the same excludes: only the changed path's folders
    expect(t.dirs).not.toContain("src");
  });

  it("a rescan reads the settings again (F-T-M4-05-04)", async () => {
    const t = await setup();
    t.setGlobal(loaded({ scrollback: 42 }));
    t.setProject(loaded({}, [], ["late project notice"]));
    await t.deliver({ rescan: true });
    expect(t.app.terminalSettings.getState().scrollback).toBe(42);
    expect(t.notices()).toContain("late project notice");
  });
});

describe("window close questions (T-M4-06, AC-M4-09, -12)", () => {
  it("unsaved documents: the close is held while asking; Cancel keeps the window, Discard closes", async () => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      watchSet: vi.fn(async () => 0),
    };
    const app = bootstrap(ipc as never, native);
    f.loadSettings();
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    const docs = app.documents.storeFor("p1");
    docs.getState().open("a.md");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.md", "changed");
    f.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.calls).toContain("hold");
    expect(app.closeFlow.store.getState().question?.kind).toBe("unsaved");
    app.closeFlow.store.getState().answer("cancel");
    await vi.advanceTimersByTimeAsync(0);
    expect(f.calls).toContain("cancel");
    expect(f.calls).not.toContain("closeReady");
    expect(docs.getState().docs[0]!.text).toBe("changed");
    // Asked again on the next close; Discard: state flushed, then the backend closes.
    f.close();
    await vi.advanceTimersByTimeAsync(0);
    app.closeFlow.store.getState().answer("discard");
    await vi.runAllTimersAsync();
    expect(f.calls.at(-1)).toBe("closeReady");
    // Answered: the hold was released before the flush (F-T-M4-06-04).
    expect(f.calls.lastIndexOf("release")).toBeLessThan(f.calls.lastIndexOf("closeReady"));
    expect(f.calls.lastIndexOf("release")).toBeGreaterThan(f.calls.lastIndexOf("hold"));
  });

  it("a session end (logout, shutdown, SIGTERM) asks nothing and flushes the state (S-B5, T-P10-02)", async () => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      watchSet: vi.fn(async () => 0),
    };
    const app = bootstrap(ipc as never, native);
    f.loadSettings();
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    const docs = app.documents.storeFor("p1");
    docs.getState().open("a.md");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.md", "changed");
    f.calls.length = 0;
    f.sessionEnd();
    await vi.runAllTimersAsync();
    expect(app.closeFlow.store.getState().question).toBeNull();
    expect(f.calls).not.toContain("hold");
    expect(f.calls).toContain("projectSave");
    expect(f.calls.at(-1)).toBe("closeReady");
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    // Drafts are off: the lost document is counted for the next start before the backend closes (T-INV-16).
    expect(f.calls).toContain("lost 1");
    expect(f.calls.indexOf("lost 1")).toBeLessThan(f.calls.indexOf("closeReady"));
  });

  it("with drafts on, a session end writes the unsaved text as a draft before it closes (J12, D-144)", async () => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      watchSet: vi.fn(async () => 0),
    };
    const app = bootstrap(ipc as never, native);
    f.loadSettings([], { ...SETTINGS, documents: { ...SETTINGS.documents, keepDrafts: true } });
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    // The project's drafts of an earlier session were asked for when it opened.
    expect(ipc.draftsList).toHaveBeenCalledWith("p1");
    const docs = app.documents.storeFor("p1");
    docs.getState().open("a.md");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.md", "changed");
    f.calls.length = 0;
    // Before the debounce: the session end writes it at once, before the backend closes.
    f.sessionEnd();
    await vi.runAllTimersAsync();
    expect(f.calls).toContain("draft file:project:a.md");
    expect(f.calls.indexOf("draft file:project:a.md")).toBeLessThan(f.calls.indexOf("closeReady"));
    expect(vi.mocked(ipc.draftsWrite).mock.calls[0]![1]).toMatchObject({ text: "changed" });
    // Kept as a draft: nothing is reported as lost (T-INV-16).
    expect(ipc.runUnsavedLost).not.toHaveBeenCalled();
  });

  it("shows how the last run ended once the settings are loaded, and Keep drafts turns them on (T-INV-16)", async () => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      runStatus: vi.fn(async () => ({
        previous: { end: "unclean", startedMs: 1, version: "1", lostUnsaved: 0 },
        pageEnd: null,
        draftsOffered: false,
      })),
      runDraftsOffered: vi.fn(async () => undefined),
      settingsWriteGlobal: vi.fn(async () => "v2"),
    };
    const app = bootstrap(ipc as never, native);
    const notice = app.services.runNotice!;
    await vi.advanceTimersByTimeAsync(0);
    // Asked at once (told once per run), shown only when drafts are known to be on or off.
    expect(ipc.runStatus).toHaveBeenCalledTimes(1);
    expect(notice.getState().notice).toBeNull();
    f.loadSettings();
    await vi.advanceTimersByTimeAsync(0);
    expect(notice.getState().notice).toMatchObject({ kind: "unclean", offerDrafts: true });
    expect(ipc.runDraftsOffered).toHaveBeenCalledTimes(1);
    const kept = notice.getState().keepDrafts();
    await vi.advanceTimersByTimeAsync(0);
    expect((vi.mocked(ipc.settingsWriteGlobal).mock.calls[0] as unknown[])[0]).toEqual([
      { key: "documents.keepDrafts", value: true },
    ]);
    // The file is read again after the write.
    f.loadSettings([], { ...SETTINGS, documents: { ...SETTINGS.documents, keepDrafts: true } });
    await kept;
    expect(notice.getState().drafts.kind).toBe("on");
  });

  it("a confirmed close without saving deletes the drafts; turning drafts off deletes them all (J12)", async () => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      watchSet: vi.fn(async () => 0),
    };
    const app = bootstrap(ipc as never, native);
    f.loadSettings([], { ...SETTINGS, documents: { ...SETTINGS.documents, keepDrafts: true } });
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    const docs = app.documents.storeFor("p1");
    docs.getState().open("a.md");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.md", "changed");
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.calls).toContain("draft file:project:a.md");
    f.close();
    await vi.advanceTimersByTimeAsync(0);
    app.closeFlow.store.getState().answer("discard");
    await vi.runAllTimersAsync();
    expect(f.calls).toContain("draft gone file:project:a.md");
    expect(f.calls.indexOf("draft gone file:project:a.md")).toBeLessThan(
      f.calls.lastIndexOf("closeReady"),
    );
    // The setting turned off: every draft on disk is deleted.
    app.globalSettings.setState({
      settings: { ...SETTINGS, documents: { ...SETTINGS.documents, keepDrafts: false } },
    });
    expect(f.calls.at(-1)).toBe("drafts cleared");
  });

  it("a window close while a project's questions are open waits for them, with a notice (F-T-M4-06-05)", async () => {
    const f = fakeIpc();
    const ipc = {
      ...f.ipc,
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      watchSet: vi.fn(async () => 0),
    };
    const app = bootstrap(ipc as never, native);
    f.loadSettings();
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    const docs = app.documents.storeFor("p1");
    docs.getState().open("a.md");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.md", "changed");
    const closing = app.services.confirmCloseProject!("p1");
    await vi.advanceTimersByTimeAsync(0);
    f.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.calls).toContain("cancel");
    expect(app.store.getState().notices.map((n) => n.text)).toContainEqual(
      expect.stringContaining("Answer the open question about closing a project first"),
    );
    app.closeFlow.store.getState().answer("cancel");
    expect(await closing).toBe(false);
  });
});

describe("project sessions (T-M9-00)", () => {
  it("keystrokes send no watch set; closing a project forgets its view state and ignores a late settings reply", async () => {
    const f = fakeIpc();
    const watchSet = vi.fn(async () => 0);
    let projectSettings: (v: unknown) => void = () => undefined;
    const ipc = {
      ...f.ipc,
      watchSet,
      settingsLoad: vi.fn((id?: string) =>
        id
          ? new Promise((r) => (projectSettings = r))
          : Promise.resolve({ settings: SETTINGS, notices: [] }),
      ),
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x\n", editable: true, baseline: {} })),
      fsStat: vi.fn(async () => ({ kind: "file", size: 1, mtimeNs: "1" })),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    const docs = app.documents.storeFor("p1");
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(150);
    const sent = watchSet.mock.calls.length;
    docs.getState().edit("a.txt", "typed");
    docs.getState().edit("a.txt", "typed more");
    await vi.advanceTimersByTimeAsync(150);
    expect(watchSet.mock.calls.length).toBe(sent);
    const editors = app.documents.editorsFor!("p1");
    editors.set("u-x", {} as never);
    await app.store.getState().close("p1");
    expect(app.documents.editorsFor!("p1")).not.toBe(editors);
    // The settings read started when the project opened answers after its close: nothing is shown.
    projectSettings({ settings: SETTINGS, notices: ["late"] });
    await vi.advanceTimersByTimeAsync(0);
    expect(app.store.getState().notices.map((n) => n.text)).not.toContain("late");
  });
});

describe("the worklog on project open (D-118, AC-M5-04)", () => {
  it("a project without an AI workspace gets no worklog and no notice", async () => {
    const f = fakeIpc();
    const worklogEnsure = vi.fn(async () => null);
    const app = bootstrap({ ...f.ipc, worklogEnsure } as never, native);
    f.loadSettings();
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    await vi.advanceTimersByTimeAsync(0);
    expect(worklogEnsure).toHaveBeenCalledWith("p1");
    expect(
      app.store
        .getState()
        .notices.map((n) => n.text)
        .join("\n"),
    ).not.toContain("worklog");
  });
});

describe("the Git source (T-M9-03, AC-M9-12)", () => {
  it("`.git` changes trigger it, coalesced; a closed project has none", async () => {
    const f = fakeIpc();
    let deliver: (b: unknown) => void = () => undefined;
    let answer: (v: unknown) => void = () => undefined;
    const gitStatus = vi.fn(() => new Promise((r) => (answer = r)));
    const ipc = {
      ...f.ipc,
      gitStatus,
      watchListen: vi.fn(async (cb: (b: unknown) => void) => void (deliver = cb)),
      watchSet: vi.fn(async () => 0),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    const git = app.sources.git("p1")!;
    expect(app.sources.git("p1")).toBe(git); // one per project
    const dirs: string[] = [];
    app.explorer.changes!.subscribe("p1", (d) => dirs.push(d));
    const hide = git.show();
    expect(gitStatus).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++)
      deliver({
        projects: [{ id: "p1", paths: [".git/index", ".git/HEAD"] }],
        globalSettings: false,
        rescan: false,
      });
    answer({ kind: "notRepository" });
    await vi.advanceTimersByTimeAsync(0);
    expect(gitStatus).toHaveBeenCalledTimes(2); // the 20 triggers: one follow-up
    answer({ kind: "notRepository" });
    await vi.advanceTimersByTimeAsync(0);
    expect(gitStatus).toHaveBeenCalledTimes(2);
    expect(git.store.getState().data).toEqual({ kind: "notRepository" });
    // The fallback interval (30 s while focused).
    await vi.advanceTimersByTimeAsync(30_000);
    expect(gitStatus).toHaveBeenCalledTimes(3);
    hide();
    await app.store.getState().close("p1");
    expect(app.sources.git("p1")).toBeNull();
  });
});

describe("a repository created in an open project (T-M9-04)", () => {
  it("`.git` appearing triggers the Git source and sends the watch set again", async () => {
    const f = fakeIpc();
    let deliver: (b: unknown) => void = () => undefined;
    const watchSet = vi.fn(async () => 0);
    const gitStatus = vi.fn(async () => ({ kind: "notRepository" }));
    const ipc = {
      ...f.ipc,
      gitStatus,
      watchSet,
      watchListen: vi.fn(async (cb: (b: unknown) => void) => void (deliver = cb)),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    await vi.advanceTimersByTimeAsync(150);
    const sets = watchSet.mock.calls.length;
    app.sources.git("p1")!.show();
    await vi.advanceTimersByTimeAsync(0);
    const dirs: string[] = [];
    app.explorer.changes!.subscribe("p1", (d) => dirs.push(d));
    deliver({ projects: [{ id: "p1", paths: [".git"] }], globalSettings: false, rescan: false });
    await vi.advanceTimersByTimeAsync(150);
    expect(gitStatus).toHaveBeenCalledTimes(2);
    expect(watchSet.mock.calls.length).toBe(sets + 1);
    expect(dirs).toContain(""); // the root lists its new `.git` folder
  });
});

describe("the agents source (T-M10-02, AC-M10-04)", () => {
  it("one CLI call per interval for all projects and the statusbar; none while nothing shows it", async () => {
    const f = fakeIpc();
    const agentsList = vi.fn(async () => ({ kind: "sessions", sessions: [] }));
    const ipc = {
      ...f.ipc,
      agentsList,
      settingsLoad: vi.fn(async () => ({
        settings: { ...SETTINGS, claude: { ...SETTINGS.claude, pollSeconds: 20 } },
        notices: [],
        globalVersion: null,
      })),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    const agents = app.sources.agents(false);
    expect(app.sources.agents(false)).toBe(agents);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(agentsList).not.toHaveBeenCalled(); // nothing shows it
    const widgets = [agents.show(), agents.show(), agents.show()]; // three projects' widgets
    const statusbar = agents.show();
    await vi.advanceTimersByTimeAsync(0);
    expect(agentsList).toHaveBeenCalledTimes(1);
    expect(agentsList).toHaveBeenLastCalledWith(false);
    await vi.advanceTimersByTimeAsync(20_000); // the configured interval
    expect(agentsList).toHaveBeenCalledTimes(2);
    // Another claude (claude.path changed): asked again at once.
    const settingsNow = app.globalSettings.getState().settings!;
    app.globalSettings.setState({
      settings: { ...settingsNow, claude: { ...settingsNow.claude, path: "/opt/claude" } },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(agentsList).toHaveBeenCalledTimes(3);
    widgets.forEach((hide) => hide());
    statusbar();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(agentsList).toHaveBeenCalledTimes(3);
  });
});

describe("the Activity source (T-M12-02, F-M12-Q-01)", () => {
  it("reads again after a save, a Jira move in the active project and a live-session change", async () => {
    const f = fakeIpc();
    const view = {
      events: [],
      skipped: 0,
      otherVersion: 0,
      git: null,
      gitError: null,
      worklog: null,
    };
    const activityRead = vi.fn(async () => view);
    let sessions = [{ id: "j1", state: "working", projects: ["p1"] }];
    const agentsList = vi.fn(async () => ({ kind: "sessions", sessions }));
    const jiraTransition = vi.fn(async () => ({ kind: "done" }));
    const fsWriteFile = vi.fn(async () => ({ kind: "saved", baseline: {} }));
    const ipc = {
      ...f.ipc,
      activityRead,
      agentsList,
      jiraTransition,
      fsWriteFile,
      fsStat: vi.fn(async () => ({ kind: "file", size: 1, mtimeNs: "1" })),
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "a\n", editable: true, baseline: {} })),
    };
    const app = bootstrap(ipc as never, native);
    await vi.advanceTimersByTimeAsync(0);
    await app.store.getState().open("/p");
    app.sources.activity("p1")!.show();
    await vi.advanceTimersByTimeAsync(0);
    expect(activityRead).toHaveBeenCalledTimes(1);

    // A save.
    const docs = app.documents.storeFor("p1");
    docs.getState().open("a.md");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.md", "b\n");
    await docs.getState().save("a.md");
    await vi.advanceTimersByTimeAsync(0);
    expect(fsWriteFile).toHaveBeenCalled();
    expect(activityRead).toHaveBeenCalledTimes(2);

    // A Jira move: the active project and the target status go to the backend.
    await app.sources.jiraTransitions.transition("ABC-1", "31", "Done");
    expect(jiraTransition).toHaveBeenCalledWith("ABC-1", "31", "p1", "Done");
    app.sources.jiraTransitions.changed("ABC-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(activityRead).toHaveBeenCalledTimes(3);

    // The live sessions: the first answer and a change trigger it, an unchanged answer does not.
    const live = app.sources.agents(false);
    live.show();
    await vi.advanceTimersByTimeAsync(0);
    expect(activityRead).toHaveBeenCalledTimes(4);
    live.trigger();
    await vi.advanceTimersByTimeAsync(0);
    expect(activityRead).toHaveBeenCalledTimes(4);
    sessions = [{ id: "j1", state: "done", projects: ["p1"] }];
    live.trigger();
    await vi.advanceTimersByTimeAsync(0);
    expect(activityRead).toHaveBeenCalledTimes(5);
  });
});
