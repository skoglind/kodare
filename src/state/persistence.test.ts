import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred, settleFakeTimers } from "../test/fixtures";
import { toggleExplorer } from "./layout";
import { PersistenceBackend } from "../test/persistenceBackend";
import { createPersistentStore, createSaver, SAVE_DELAY_MS } from "./persistence";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createSaver", () => {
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
});

function setup(backend = new PersistenceBackend()) {
  const { store, persistence } = createPersistentStore(backend);
  const s = () => store.getState();
  const roots = () => s().projects.map((p) => p.root);
  const active = () => s().projects.find((p) => p.id === s().activeId)?.root;
  return { backend, store, persistence, s, roots, active };
}

describe("project state saves", () => {
  it("waits for a save in progress before releasing, then writes the newest state", async () => {
    const backend = new PersistenceBackend();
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
});

describe("restore", () => {
  it("a folder missing at one start and there at the next is in its old place, the active tab too", async () => {
    const roots = ["/usb", "/a", "/usb2", "/b", "/c"];
    const backend = new PersistenceBackend({ projects: roots, active: 3, recent: roots }, [
      "/usb",
      "/usb2",
    ]);
    const first = setup(backend);
    await first.persistence.restore();
    await vi.advanceTimersByTimeAsync(1000);
    const saved = backend.sessions.at(-1)!;
    expect(saved.projects).toEqual(roots);

    const { s, persistence } = setup(new PersistenceBackend(saved));
    await persistence.restore();
    expect(s().projects.map((p) => p.root)).toEqual(roots);
    expect(s().projects.find((p) => p.id === s().activeId)?.root).toBe("/b");
  });

  it("never saves app state when it could not be loaded", async () => {
    const backend = new PersistenceBackend();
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

describe("close handshake", () => {
  it("writes pending project and app state before telling the backend to close", async () => {
    const backend = new PersistenceBackend({ projects: ["/a", "/b"], active: 0 });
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
});
