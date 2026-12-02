// T-M1-07 — debounced saves (AC-M1-14), flush before release and close (AC-M1-20), restore (AC-M1-18, REQ-PRJ-08).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSession, AppState, AppStateLoaded, ProjectState } from "../ipc/types";
import { deferred, FakeBackend, settleFakeTimers } from "../test/fixtures";
import { toggleExplorer } from "./layout";
import { homeFolders, setHomeFolders } from "./homeFolder";
import { INBOX_WINDOW_DEFAULT } from "../test/inboxFixtures";
import {
  createPersistentStore,
  createSaver,
  SAVE_DELAY_MS,
  type PersistenceIpc,
} from "./persistence";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createSaver", () => {
  it("writes the latest value once, SAVE_DELAY_MS after the last change", async () => {
    const write = vi.fn(() => Promise.resolve());
    const saver = createSaver(write, SAVE_DELAY_MS);
    saver.schedule(1);
    await vi.advanceTimersByTimeAsync(300);
    saver.schedule(2);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    expect(write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(write.mock.calls).toEqual([[2]]);
  });

  it("never starts a write while the previous one is in progress, and then writes the newest value", async () => {
    const gates: ReturnType<typeof deferred<void>>[] = [];
    const write = vi.fn(() => {
      const d = deferred();
      gates.push(d);
      return d.promise;
    });
    const saver = createSaver(write, SAVE_DELAY_MS);
    saver.schedule(1);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    saver.schedule(2);
    saver.schedule(3);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 4);
    expect(write.mock.calls).toEqual([[1]]);
    gates[0]!.resolve();
    await settleFakeTimers();
    expect(write.mock.calls).toEqual([[1], [3]]);
    gates[1]!.resolve();
    await settleFakeTimers();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("flush writes at once, waits for a write in progress and the value scheduled during it", async () => {
    const gates: ReturnType<typeof deferred<void>>[] = [];
    const write = vi.fn(() => {
      const d = deferred();
      gates.push(d);
      return d.promise;
    });
    const saver = createSaver(write, SAVE_DELAY_MS);
    saver.schedule("a");
    const first = saver.flush();
    await settleFakeTimers();
    expect(write.mock.calls).toEqual([["a"]]);
    saver.schedule("b");
    let done = false;
    const second = saver.flush().then(() => (done = true));
    gates[0]!.resolve();
    await settleFakeTimers();
    expect(write.mock.calls).toEqual([["a"], ["b"]]);
    expect(done).toBe(false);
    gates[1]!.resolve();
    await Promise.all([first, second]);
    expect(done).toBe(true);
    // The debounce timer of "b" was cancelled by the flush: no third write.
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 2);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("flush without a pending value does not write; a failed write does not stop later ones", async () => {
    const write = vi.fn((v: number) =>
      v === 1 ? Promise.reject(new Error("x")) : Promise.resolve(),
    );
    const saver = createSaver(write, SAVE_DELAY_MS);
    await saver.flush();
    expect(write).not.toHaveBeenCalled();
    saver.schedule(1);
    await saver.flush();
    saver.schedule(2);
    await saver.flush();
    expect(write.mock.calls).toEqual([[1], [2]]);
  });
});

const APP_DEFAULT: AppState = {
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

/** FakeBackend plus the persistence commands; every call is logged in `calls`. */
class Backend extends FakeBackend implements PersistenceIpc {
  saves: { id: string; state: ProjectState }[] = [];
  sessions: AppSession[] = [];
  appState: AppState = APP_DEFAULT;
  loadNotices: string[] = [];
  homes: string[] = [];
  loadFails = false;
  saveError: unknown = null;
  /** When set, project saves wait for this gate. */
  saveGate: Promise<void> | null = null;

  async projectSave(id: string, state: ProjectState): Promise<void> {
    this.calls.push(`save ${id}`);
    if (this.saveGate) await this.saveGate;
    if (this.saveError) throw this.saveError;
    if (!this.open.has(id))
      throw { kind: "UnknownProject", message: "the project is no longer open" };
    this.saves.push({ id, state });
  }
  async appStateLoad(): Promise<AppStateLoaded> {
    this.calls.push("appStateLoad");
    if (this.loadFails) throw { kind: "Io", message: "boom" };
    return { state: this.appState, notices: this.loadNotices, homes: this.homes };
  }
  async appStateSave(session: AppSession): Promise<void> {
    this.calls.push("appStateSave");
    this.sessions.push(session);
  }
  async windowCloseReady(): Promise<void> {
    this.calls.push("closeReady");
  }
}

function setup(backend = new Backend()) {
  const { store, persistence } = createPersistentStore(backend);
  return { backend, store, persistence, s: () => store.getState() };
}

describe("project state saves", () => {
  it("writes a layout change within 1 s after the last change, once, and never the state as opened (AC-M1-14)", async () => {
    const { backend, s } = setup();
    const id = (await s().open("/a"))!;
    await vi.advanceTimersByTimeAsync(2000);
    expect(backend.saves).toEqual([]);

    s().updateLayout(id, toggleExplorer);
    await vi.advanceTimersByTimeAsync(200);
    s().updateLayout(id, (l) => ({ ...l, explorerWidth: 300 }));
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    expect(backend.saves).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(backend.saves).toHaveLength(1);
    expect(backend.saves[0]!.state.layout).toMatchObject({
      explorerVisible: false,
      explorerWidth: 300,
    });
    expect(backend.saves[0]!.state).toBe(s().projects[0]!.state);
  });

  it("does not save projects whose state cannot be persisted", async () => {
    const backend = new Backend();
    const realOpen = backend.projectOpen.bind(backend);
    backend.projectOpen = async (path) => ({ ...(await realOpen(path)), persistent: false });
    const { s } = setup(backend);
    const id = (await s().open("/a"))!;
    s().updateLayout(id, toggleExplorer);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 4);
    expect(backend.calls.filter((c) => c.startsWith("save"))).toEqual([]);
  });

  it("writes the pending state before the project is released, and nothing after", async () => {
    const { backend, s } = setup();
    const id = (await s().open("/a"))!;
    s().updateLayout(id, toggleExplorer);
    await s().close(id);
    expect(backend.calls).toEqual(["open /a", `save ${id}`, `close ${id}`]);
    expect(backend.saves[0]!.state.layout.explorerVisible).toBe(false);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 4);
    expect(backend.calls).toHaveLength(3);
  });

  it("waits for a save in progress before releasing, then writes the newest state", async () => {
    const backend = new Backend();
    const { s } = setup(backend);
    const id = (await s().open("/a"))!;
    const gate = deferred();
    backend.saveGate = gate.promise;
    s().updateLayout(id, toggleExplorer);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    s().updateLayout(id, (l) => ({ ...l, explorerWidth: 333 }));
    const closing = s().close(id);
    await settleFakeTimers();
    expect(backend.calls).toEqual(["open /a", `save ${id}`]);
    gate.resolve();
    await closing;
    expect(backend.calls).toEqual(["open /a", `save ${id}`, `save ${id}`, `close ${id}`]);
    expect(backend.saves.map((x) => x.state.layout.explorerWidth)).toEqual([
      backend.saves[0]!.state.layout.explorerWidth,
      333,
    ]);
  });

  it("does not release a closed project before its final save when the root is reopened at once (F-T-M1-07-01)", async () => {
    const backend = new Backend();
    const { s } = setup(backend);
    const id = (await s().open("/a"))!;
    const gate = deferred();
    backend.saveGate = gate.promise;
    s().updateLayout(id, (l) => ({ ...l, explorerWidth: 321 }));
    const closing = s().close(id);
    const reopening = s().open("/a");
    await settleFakeTimers();
    gate.resolve();
    await Promise.all([closing, reopening]);
    expect(backend.calls).toEqual(["open /a", `save ${id}`, `close ${id}`, "open /a"]);
    expect(backend.saves.map((x) => x.state.layout.explorerWidth)).toEqual([321]);
  });

  it("reports a failing save once until it succeeds again", async () => {
    const backend = new Backend();
    const { s } = setup(backend);
    const id = (await s().open("/a"))!;
    backend.saveError = { kind: "NotWritable", message: "read-only file system" };
    for (let i = 0; i < 3; i++) {
      s().updateLayout(id, (l) => ({ ...l, explorerWidth: 200 + i }));
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    }
    expect(s().notices.map((n) => n.text)).toEqual([
      "Could not save the state of /a: read-only file system",
    ]);
  });
});

describe("restore (AC-M1-18, REQ-PRJ-08)", () => {
  it("reopens the saved projects in order with the same active tab", async () => {
    const backend = new Backend();
    backend.appState = { ...APP_DEFAULT, projects: ["/c", "/a", "/b"], active: 1, recent: ["/a"] };
    const { s, persistence } = setup(backend);
    await persistence.restore();
    expect(s().projects.map((p) => p.root)).toEqual(["/c", "/a", "/b"]);
    expect(s().projects.find((p) => p.id === s().activeId)?.root).toBe("/a");
  });

  it("skips roots that no longer exist with a notice and keeps the active tab's neighbour active", async () => {
    const backend = new Backend({}, ["/gone"]);
    backend.appState = { ...APP_DEFAULT, projects: ["/a", "/gone", "/c", "/d"], active: 1 };
    backend.loadNotices = ["app.json was corrupt"];
    const { s, persistence } = setup(backend);
    await persistence.restore();
    expect(s().projects.map((p) => p.root)).toEqual(["/a", "/c", "/d"]);
    expect(s().projects.find((p) => p.id === s().activeId)?.root).toBe("/c");
    expect(s().notices.map((n) => n.text)).toEqual([
      "app.json was corrupt",
      "Could not open /gone: it does not exist",
      "A project folder was not available; Kodare opens it again at the next start. Remove it from the recent list on the start screen (×) to forget it.",
    ]);
  });

  it("keeps a folder that was not available in the saved session until it is removed from the recent list (STAB-15)", async () => {
    const backend = new Backend({}, ["/usb"]);
    backend.appState = {
      ...APP_DEFAULT,
      projects: ["/a", "/usb"],
      active: 0,
      recent: ["/a", "/usb"],
    };
    const { s, persistence } = setup(backend);
    await persistence.restore();
    expect(s().projects.map((p) => p.root)).toEqual(["/a"]);
    await s().open("/b");
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    // Saved after the open ones: tried again at the next start.
    expect(backend.sessions.at(-1)?.projects).toEqual(["/a", "/b", "/usb"]);
    // Removed from the recent list (×): forgotten.
    s().setRecent(s().recent.filter((r) => r !== "/usb"));
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(backend.sessions.at(-1)?.projects).toEqual(["/a", "/b"]);
  });

  it("falls back to the left neighbour when the active tab was last and is gone", async () => {
    const backend = new Backend({}, ["/gone"]);
    backend.appState = { ...APP_DEFAULT, projects: ["/a", "/b", "/gone"], active: 2 };
    const { s, persistence } = setup(backend);
    await persistence.restore();
    expect(s().projects.find((p) => p.id === s().activeId)?.root).toBe("/b");
  });

  it("does not save app state before restore, then saves the restored session", async () => {
    const backend = new Backend({}, ["/gone"]);
    backend.appState = {
      ...APP_DEFAULT,
      projects: ["/a", "/gone"],
      active: 0,
      recent: ["/x", "/a"],
    };
    const { s, persistence } = setup(backend);
    await s().open("/early");
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 4);
    expect(backend.sessions).toEqual([]);
    await persistence.restore();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(backend.sessions).toEqual([
      { projects: ["/early", "/a"], active: 0, recent: ["/early", "/x", "/a"] },
    ]);
  });

  it("keeps a folder opened during the restore active and records it as recent (F-T-M1-07-02)", async () => {
    const backend = new Backend();
    backend.appState = { ...APP_DEFAULT, projects: ["/a", "/b"], active: 0, recent: ["/a"] };
    const { s, persistence } = setup(backend);
    const restoring = persistence.restore();
    await settleFakeTimers();
    const cli = s().open("/cli");
    await Promise.all([restoring, cli]);
    expect(s().projects.map((p) => p.root)).toEqual(["/a", "/b", "/cli"]);
    expect(s().projects.find((p) => p.id === s().activeId)?.root).toBe("/cli");
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(backend.sessions.at(-1)?.recent).toEqual(["/cli", "/a"]);
  });

  it("never saves app state when it could not be loaded", async () => {
    const backend = new Backend();
    backend.loadFails = true;
    const { s, persistence } = setup(backend);
    await persistence.restore();
    expect(s().notices[0]?.text).toMatch(/^Could not load the application state/);
    await s().open("/a");
    await persistence.flushAll();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 4);
    expect(backend.calls).not.toContain("appStateSave");
  });
});

describe("app state saves", () => {
  async function restored(state: Partial<AppState> = {}) {
    const ctx = setup();
    ctx.backend.appState = { ...APP_DEFAULT, ...state };
    await ctx.persistence.restore();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    ctx.backend.sessions = [];
    return ctx;
  }

  it("saves tab order and active tab (debounced), and prepends newly opened roots to recent (max 10)", async () => {
    const recent = Array.from({ length: 10 }, (_, i) => `/r${i}`);
    const { backend, s } = await restored({ projects: ["/a"], active: 0, recent });
    await s().open("/b");
    await s().open("/r5");
    s().switchRelative(1);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(backend.sessions).toEqual([
      {
        projects: ["/a", "/b", "/r5"],
        active: 0,
        recent: ["/r5", "/b", "/r0", "/r1", "/r2", "/r3", "/r4", "/r6", "/r7", "/r8"],
      },
    ]);
  });

  it("does not save app state for layout-only changes", async () => {
    const { backend, s } = await restored({ projects: ["/a"], active: 0 });
    s().updateLayout(s().activeId!, toggleExplorer);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 2);
    expect(backend.sessions).toEqual([]);
  });

  it("saves an empty session after the last project is closed", async () => {
    const { backend, s } = await restored({ projects: ["/a"], active: 0 });
    await s().close(s().activeId!);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(backend.sessions).toEqual([{ projects: [], active: null, recent: [] }]);
  });

  it("keeps the recent list in the store, where the start screen reads it, and saves a removal (T-INV-57)", async () => {
    const { backend, s } = await restored({ recent: ["/x", "/y"] });
    expect(s().recent).toEqual(["/x", "/y"]);
    await s().open("/a");
    expect(s().recent).toEqual(["/a", "/x", "/y"]);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    backend.sessions = [];
    s().forgetRecent("/x");
    s().forgetRecent("/not-there");
    expect(s().recent).toEqual(["/a", "/y"]);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(backend.sessions).toEqual([{ projects: ["/a"], active: 0, recent: ["/a", "/y"] }]);
  });

  it("saves the new tab order after a tab is moved (T-INV-57)", async () => {
    const { backend, s } = await restored({ projects: ["/a", "/b"], active: 0 });
    s().move(s().activeId!, 1);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(backend.sessions.at(-1)).toMatchObject({ projects: ["/b", "/a"], active: 1 });
  });

  it("records the home folder the backend names, for the terminal header's ~ (T-INV-57, UX-07)", async () => {
    const ctx = setup();
    ctx.backend.homes = ["/home/u", "/var/home/u"];
    await ctx.persistence.restore();
    expect(homeFolders()).toEqual(["/var/home/u", "/home/u"]);
    setHomeFolders([]);
  });
});

describe("close handshake (AC-M1-20)", () => {
  it("writes pending project and app state before telling the backend to close", async () => {
    const backend = new Backend();
    backend.appState = { ...APP_DEFAULT, projects: ["/a", "/b"], active: 0 };
    const { s, persistence } = setup(backend);
    await persistence.restore();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    const [a, b] = s().projects.map((p) => p.id);
    s().updateLayout(a!, toggleExplorer);
    s().updateLayout(b!, toggleExplorer);
    s().activate(b!);
    backend.calls = [];
    await persistence.closeRequested();
    expect([...backend.calls].sort()).toEqual(
      ["appStateSave", "closeReady", `save ${a}`, `save ${b}`].sort(),
    );
    expect(backend.calls.at(-1)).toBe("closeReady");
    expect(backend.sessions.at(-1)?.active).toBe(1);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 4);
    expect(backend.calls).toHaveLength(4);
  });

  it("still tells the backend to close when nothing is pending", async () => {
    const { backend, persistence } = setup();
    await persistence.closeRequested();
    expect(backend.calls).toEqual(["closeReady"]);
  });
});
