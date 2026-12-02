import { describe, expect, it, vi } from "vitest";
import type { WatchBatch } from "../ipc/types";
import type { ProjectStoreApi } from "../state/projectStore";
import type { ProjectSession } from "./projectSession";
import { createWatching, isProjectSettingsPath, WORK_TREE_DELAY } from "./watching";

const emitter = () => ({ emit: vi.fn() });

// TASK-000090: the Documents window's open files are watched with the panel's (the main window owns the watch sets).
describe("the Documents window's files", () => {
  it("are in the project's watch set beside the panel's own tabs, each once", async () => {
    vi.useFakeTimers();
    try {
      const watchSet = vi.fn((..._args: unknown[]) => Promise.resolve(0));
      const session = {
        id: "p1",
        disposed: false,
        watch: {
          sent: null,
          timer: null,
          dirs: new Set(),
          files: new Set(),
          retries: 0,
          gitTimer: null,
          aiwsSent: null,
          promptsSent: null,
        },
        docs: {
          getState: () => ({ docs: [{ kind: "file", path: "a.txt", root: "project" }] }),
        },
        folderChanges: emitter(),
        fileChanges: emitter(),
        gitChanges: emitter(),
        aiwsFileChanges: emitter(),
        aiwsFolderChanges: emitter(),
      } as unknown as ProjectSession;
      const store = {
        getState: () => ({ projects: [{ id: "p1", state: { explorer: { expanded: [] } } }] }),
        subscribe: () => () => {},
      } as unknown as ProjectStoreApi;
      const watching = createWatching({
        ipc: { watchSet, watchListen: () => Promise.resolve() },
        store,
        session: (id) => (id === "p1" ? session : undefined),
        sessions: () => [session],
        notify: vi.fn(),
        globalSettingsChanged: vi.fn(),
        projectSettingsChanged: vi.fn(),
        windowFiles: (_id, root) => (root === "project" ? ["a.txt", "b.txt"] : []),
      });
      watching.send("p1", 0);
      await vi.advanceTimersByTimeAsync(0);
      expect(watchSet).toHaveBeenCalledWith("p1", [""], ["a.txt", "b.txt"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

function setup() {
  let onBatch: (batch: WatchBatch) => void = () => {};
  const git = { trigger: vi.fn() };
  const session = {
    id: "p1",
    disposed: false,
    watch: {
      sent: null,
      timer: null,
      dirs: new Set(),
      files: new Set(),
      retries: 0,
      gitTimer: null,
    },
    folderChanges: emitter(),
    fileChanges: emitter(),
    gitChanges: emitter(),
    aiwsFileChanges: emitter(),
    aiwsFolderChanges: emitter(),
    sources: { git },
  } as unknown as ProjectSession;
  const store = {
    getState: () => ({ projects: [] }),
    subscribe: () => () => {},
  } as unknown as ProjectStoreApi;
  const projectSettingsChanged = vi.fn();
  const watching = createWatching({
    ipc: {
      watchSet: vi.fn(() => Promise.resolve(0)),
      watchListen: (cb) => {
        onBatch = cb;
        return Promise.resolve();
      },
    },
    store,
    session: (id) => (id === "p1" ? session : undefined),
    sessions: () => [session],
    notify: vi.fn(),
    globalSettingsChanged: vi.fn(),
    projectSettingsChanged,
  });
  const report = (paths: string[], root?: "aiWorkspace") =>
    onBatch({
      projects: [{ id: "p1", paths, ...(root ? { root } : {}) }],
      globalSettings: false,
      rescan: false,
    });
  return { report, projectSettingsChanged, session, git, watching };
}

// T-INV-33, WA-02: only `.git` entries refreshed the Git status; a save or an edit by Claude Code waited for the
// 30 s interval.
describe("work-tree changes refresh the Git status", () => {
  it("a batch naming a project file asks the Git source again once, after the delay", async () => {
    vi.useFakeTimers();
    try {
      const { report, session, git } = setup();
      report(["src/a.ts"]);
      report(["src/b.ts", "README.md"]);
      expect(git.trigger).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(WORK_TREE_DELAY);
      expect(git.trigger).toHaveBeenCalledTimes(1);
      // The commits did not change: the Activity, Changelog and blame are not asked.
      expect(session.gitChanges.emit).not.toHaveBeenCalled();
      // Further changes: another refresh (a pending one is not pushed back by a stream of changes).
      report(["src/a.ts"]);
      await vi.advanceTimersByTimeAsync(WORK_TREE_DELAY / 2);
      report(["src/a.ts"]);
      await vi.advanceTimersByTimeAsync(WORK_TREE_DELAY / 2);
      expect(git.trigger).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("`.git` entries alone and the AI workspace outside the project do not count as work-tree changes", async () => {
    vi.useFakeTimers();
    try {
      const { report, session, git } = setup();
      report([".git/index", ".git/HEAD"]);
      report(["notes.md"], "aiWorkspace");
      await vi.advanceTimersByTimeAsync(WORK_TREE_DELAY * 2);
      expect(git.trigger).not.toHaveBeenCalled();
      expect(session.gitChanges.emit).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a save in Kodare refreshes it too; nothing runs after the project closed", async () => {
    vi.useFakeTimers();
    try {
      const { watching, session, git } = setup();
      watching.workTreeChanged("p1");
      watching.workTreeChanged("other");
      await vi.advanceTimersByTimeAsync(WORK_TREE_DELAY);
      expect(git.trigger).toHaveBeenCalledTimes(1);
      watching.workTreeChanged("p1");
      (session as unknown as { disposed: boolean }).disposed = true;
      await vi.advanceTimersByTimeAsync(WORK_TREE_DELAY);
      expect(git.trigger).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

// D-147 / T-P10-07: the shared .kodare/config.json changed on disk (a git pull) reads the settings again, like
// settings.json.
describe("project settings files on disk", () => {
  it("names settings.json and config.json only", () => {
    expect(isProjectSettingsPath(".kodare/settings.json")).toBe(true);
    expect(isProjectSettingsPath(".kodare/config.json")).toBe(true);
    expect(isProjectSettingsPath("config.json")).toBe(false);
    expect(isProjectSettingsPath(".kodare/project.json")).toBe(false);
    expect(isProjectSettingsPath("src/.kodare/config.json")).toBe(false);
  });

  it("reloads the project's settings when either file changes", () => {
    const { report, projectSettingsChanged } = setup();
    report(["src/a.ts"]);
    expect(projectSettingsChanged).not.toHaveBeenCalled();
    report([".kodare/config.json"]);
    expect(projectSettingsChanged).toHaveBeenCalledTimes(1);
    expect(projectSettingsChanged).toHaveBeenCalledWith("p1");
    report([".kodare/settings.json", ".kodare/config.json"]);
    expect(projectSettingsChanged).toHaveBeenCalledTimes(2);
  });
});

// A `git init` in the root just before the root's watch began sent no event: the Git source checks once more when the
// root becomes watched (seen in E2E: the widget kept the repository above the project).
describe("the root's watch beginning", () => {
  it("refreshes the Git source once, not on later sends", async () => {
    vi.useFakeTimers();
    try {
      const session = {
        id: "p1",
        disposed: false,
        watch: { sent: null, timer: null, dirs: new Set(), files: new Set(), retries: 0 },
        docs: { getState: () => ({ docs: [] }) },
        folderChanges: emitter(),
        fileChanges: emitter(),
        gitChanges: emitter(),
        aiwsFileChanges: emitter(),
        aiwsFolderChanges: emitter(),
      } as unknown as ProjectSession;
      let expanded: string[] = [];
      const store = {
        getState: () => ({ projects: [{ id: "p1", state: { explorer: { expanded } } }] }),
        subscribe: () => () => {},
      } as unknown as ProjectStoreApi;
      const watching = createWatching({
        ipc: { watchSet: vi.fn(() => Promise.resolve(0)), watchListen: () => Promise.resolve() },
        store,
        session: (id) => (id === "p1" ? session : undefined),
        sessions: () => [],
        notify: vi.fn(),
        globalSettingsChanged: vi.fn(),
        projectSettingsChanged: vi.fn(),
      });
      watching.send("p1");
      await vi.advanceTimersByTimeAsync(200);
      expect(session.gitChanges.emit).toHaveBeenCalledTimes(1);
      expanded = ["src"];
      watching.send("p1");
      await vi.advanceTimersByTimeAsync(200);
      expect(session.gitChanges.emit).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
