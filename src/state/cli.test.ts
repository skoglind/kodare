// T-M1-08 — command-line directories open after the restore and end up active (AC-M1-21, AC-M1-22).
import { describe, expect, it } from "vitest";
import type { AppState, AppStateLoaded } from "../ipc/types";
import { FakeBackend, nextMacrotask } from "../test/fixtures";
import { restoreThenListen } from "./cli";
import { INBOX_WINDOW_DEFAULT } from "../test/inboxFixtures";
import { createPersistentStore } from "./persistence";

const WINDOW = { width: 1400, height: 900, maximized: false, fullscreen: false };

class Backend extends FakeBackend {
  appState: AppState = {
    version: 1,
    projects: [],
    active: null,
    window: WINDOW,
    recent: [],
    inbox: INBOX_WINDOW_DEFAULT,
    tasksWindow: INBOX_WINDOW_DEFAULT,
    documentsWindow: INBOX_WINDOW_DEFAULT,
    guideSeen: true,
  };
  onOpen: ((dir: string) => void) | null = null;
  listenFails = false;
  async projectSave(): Promise<void> {}
  async appStateLoad(): Promise<AppStateLoaded> {
    this.calls.push("appStateLoad");
    return { state: this.appState, notices: [], homes: [] };
  }
  async appStateSave(): Promise<void> {}
  async windowCloseReady(): Promise<void> {}
  async cliListen(onOpen: (dir: string) => void): Promise<void> {
    this.calls.push("cliListen");
    if (this.listenFails) throw { kind: "Io", message: "no channel" };
    this.onOpen = onOpen;
  }
}

function setup(state: Partial<AppState> = {}, missing: string[] = []) {
  const backend = new Backend({}, missing);
  backend.appState = { ...backend.appState, ...state };
  const { store, persistence } = createPersistentStore(backend);
  const active = () =>
    store.getState().projects.find((p) => p.id === store.getState().activeId)?.root;
  const roots = () => store.getState().projects.map((p) => p.root);
  return { backend, store, persistence, active, roots };
}

describe("restoreThenListen", () => {
  it("listens only after the restore has finished", async () => {
    const { backend, store, persistence } = setup({ projects: ["/a"], active: 0 });
    await restoreThenListen(store, persistence, backend);
    expect(backend.calls).toEqual(["appStateLoad", "open /a", "cliListen"]);
  });

  it("opens a command-line folder in addition to the restored ones and makes it active (AC-M1-21)", async () => {
    const { backend, store, persistence, active, roots } = setup({
      projects: ["/a", "/b"],
      active: 0,
    });
    await restoreThenListen(store, persistence, backend);
    backend.onOpen!("/c");
    await nextMacrotask(); // the store's open queue finishes
    expect(roots()).toEqual(["/a", "/b", "/c"]);
    expect(active()).toBe("/c");
  });

  it("activates a folder that was also restored instead of opening it twice", async () => {
    const { backend, store, persistence, active, roots } = setup({
      projects: ["/a", "/b"],
      active: 1,
    });
    await restoreThenListen(store, persistence, backend);
    backend.onOpen!("/a");
    await nextMacrotask();
    expect(roots()).toEqual(["/a", "/b"]);
    expect(active()).toBe("/a");
  });

  it("opens hand-overs from later invocations in order (AC-M1-22)", async () => {
    const { backend, store, persistence, active, roots } = setup();
    await restoreThenListen(store, persistence, backend);
    backend.onOpen!("/x");
    backend.onOpen!("/y");
    await nextMacrotask();
    expect(roots()).toEqual(["/x", "/y"]);
    expect(active()).toBe("/y");
  });

  it("shows a notice for an invalid folder and keeps the active project (AC-M1-22)", async () => {
    const { backend, store, persistence, active } = setup({ projects: ["/a"], active: 0 }, [
      "/gone",
    ]);
    await restoreThenListen(store, persistence, backend);
    backend.onOpen!("/gone");
    await nextMacrotask();
    expect(active()).toBe("/a");
    expect(store.getState().notices.map((n) => n.text)).toEqual([
      "Could not open /gone: it does not exist",
    ]);
  });

  it("reports a failure to listen as a notice", async () => {
    const { backend, store, persistence } = setup();
    backend.listenFails = true;
    await restoreThenListen(store, persistence, backend);
    expect(store.getState().notices.map((n) => n.text)).toEqual([
      "Could not open folders from the command line: no channel",
    ]);
  });
});
