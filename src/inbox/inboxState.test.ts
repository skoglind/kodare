// T-M7-06 — the Decision Inbox window's state (AC-M7-12): follows the main window's active project tab unless pinned,
// switches only among open projects, acts on each open request once (a project, or a command-line root once it is
// open), falls back when its project closes, keeps a selection per project, and its window options.
import { describe, expect, it, vi } from "vitest";
import type { InboxSnapshot } from "../ipc/types";
import { createInboxState, currentProject, type InboxServices } from "./inboxState";

const p = (id: string, name = id) => ({ id, name, root: `/home/u/${name}` });

function setup(over: Partial<InboxServices> = {}) {
  let push: (s: InboxSnapshot) => void = () => undefined;
  const services = {
    listen: vi.fn(async (cb: (s: InboxSnapshot) => void) => void (push = cb)),
    setOptions: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    drafts: vi.fn(async () => undefined),
    openFile: vi.fn(async () => undefined),
    ...over,
  };
  const store = createInboxState(services);
  const send = (s: Partial<InboxSnapshot>) =>
    push({
      projects: [],
      active: null,
      request: null,
      alwaysOnTop: false,
      reopenAtStart: false,
      closeAsked: 0,
      ...s,
    });
  return { store, services, send };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("the Inbox window's state", () => {
  it("connects once and shows the main window's active project", async () => {
    const { store, services, send } = setup();
    await store.getState().start();
    await store.getState().start();
    expect(services.listen).toHaveBeenCalledTimes(1);
    expect(store.getState().link).toEqual({ kind: "live" });
    send({ projects: [p("a"), p("b")], active: "b" });
    expect(store.getState().current).toBe("b");
    expect(currentProject(store.getState())?.name).toBe("b");
  });

  it("says so when it cannot connect", async () => {
    const { store } = setup({ listen: async () => Promise.reject(new Error("denied")) });
    await store.getState().start();
    expect(store.getState().link).toEqual({ kind: "failed", message: "denied" });
  });

  it("follows the active tab by default", async () => {
    const { store, send } = setup();
    await store.getState().start();
    send({ projects: [p("a"), p("b")], active: "a" });
    send({ projects: [p("a"), p("b")], active: "b" });
    expect(store.getState().current).toBe("b");
    expect(store.getState().pinned).toBe(false);
  });

  it("choosing another project pins it; following again shows the active one", async () => {
    const { store, send } = setup();
    await store.getState().start();
    send({ projects: [p("a"), p("b"), p("c")], active: "a" });
    store.getState().choose("c");
    expect(store.getState()).toMatchObject({ current: "c", pinned: true });
    send({ projects: [p("a"), p("b"), p("c")], active: "b" });
    expect(store.getState().current).toBe("c");
    store.getState().setPinned(false);
    expect(store.getState()).toMatchObject({ current: "b", pinned: false });
  });

  it("choosing the active project keeps following; a project that is not open cannot be chosen", async () => {
    const { store, send } = setup();
    await store.getState().start();
    send({ projects: [p("a"), p("b")], active: "a" });
    store.getState().choose("a");
    expect(store.getState().pinned).toBe(false);
    store.getState().choose("nope");
    expect(store.getState().current).toBe("a");
  });

  it("pinning keeps the shown project when the tab changes", async () => {
    const { store, send } = setup();
    await store.getState().start();
    send({ projects: [p("a"), p("b")], active: "a" });
    store.getState().setPinned(true);
    send({ projects: [p("a"), p("b")], active: "b" });
    expect(store.getState().current).toBe("a");
  });

  it("when its project closes it shows the active one and follows again, or none", async () => {
    const { store, send } = setup();
    await store.getState().start();
    send({ projects: [p("a"), p("b")], active: "a" });
    store.getState().choose("b");
    send({ projects: [p("a")], active: "a" });
    expect(store.getState()).toMatchObject({ current: "a", pinned: false });
    send({ projects: [], active: null });
    expect(store.getState().current).toBeNull();
    expect(currentProject(store.getState())).toBeNull();
  });

  it("acts on a request for a project once (the widget's button), pinning it when it is not active", async () => {
    const { store, send } = setup();
    await store.getState().start();
    const projects = [p("a"), p("b")];
    send({
      projects,
      active: "a",
      request: { seq: 1, projectId: "b", root: null, decisionId: null },
    });
    expect(store.getState()).toMatchObject({ current: "b", pinned: true });
    store.getState().setPinned(false);
    // The same request again (any later snapshot carries it) changes nothing.
    send({
      projects,
      active: "a",
      request: { seq: 1, projectId: "b", root: null, decisionId: null },
    });
    expect(store.getState().current).toBe("a");
    send({
      projects,
      active: "a",
      request: { seq: 2, projectId: "a", root: null, decisionId: null },
    });
    expect(store.getState()).toMatchObject({ current: "a", pinned: false });
  });

  it("a command-line root waits until that project is open", async () => {
    const { store, send } = setup();
    await store.getState().start();
    const request = { seq: 1, projectId: null, root: "/home/u/site", decisionId: null };
    send({ projects: [p("a")], active: "a", request });
    expect(store.getState().current).toBe("a");
    send({ projects: [p("a"), p("s", "site")], active: "a", request });
    expect(store.getState()).toMatchObject({ current: "s", pinned: true });
  });

  it("keeps a selection per project and drops closed projects' selections", async () => {
    const { store, send } = setup();
    await store.getState().start();
    send({ projects: [p("a"), p("b")], active: "a" });
    store.getState().select("DEC-000001");
    store.getState().choose("b");
    store.getState().select("DEC-000002");
    store.getState().choose("a");
    expect(store.getState().selected).toEqual({ a: "DEC-000001", b: "DEC-000002" });
    store.getState().select(null);
    expect(store.getState().selected).toEqual({ b: "DEC-000002" });
    send({ projects: [p("a")], active: "a" });
    expect(store.getState().selected).toEqual({});
  });

  it("sets its window options, and goes back with the reason when that fails", async () => {
    const { store, services, send } = setup();
    await store.getState().start();
    send({ projects: [p("a")], active: "a", alwaysOnTop: false, reopenAtStart: true });
    await store.getState().setOptions({ alwaysOnTop: true });
    expect(services.setOptions).toHaveBeenLastCalledWith(true, true);
    expect(store.getState()).toMatchObject({ alwaysOnTop: true, reopenAtStart: true });
    vi.mocked(services.setOptions).mockRejectedValueOnce(new Error("no window"));
    await store.getState().setOptions({ reopenAtStart: false });
    expect(store.getState()).toMatchObject({
      alwaysOnTop: true,
      reopenAtStart: true,
      optionsError: "no window",
    });
  });

  it("closes its window", async () => {
    const { store, services } = setup();
    store.getState().close();
    await flush();
    expect(services.close).toHaveBeenCalledTimes(1);
  });

  it("a request naming a decision selects it (the close question's unsent answer, T-M7-07)", async () => {
    const { store, send } = setup();
    await store.getState().start();
    const projects = [p("a"), p("b")];
    send({ projects, active: "a" });
    store.getState().select("DEC-000001");
    send({
      projects,
      active: "a",
      request: { seq: 1, projectId: "b", root: null, decisionId: "DEC-000007" },
    });
    expect(store.getState()).toMatchObject({
      current: "b",
      selected: { a: "DEC-000001", b: "DEC-000007" },
    });
  });

  it("asks once per close the backend holds for unsent answers; Keep editing or discard and close (T-M7-07)", async () => {
    const { store, services, send } = setup();
    await store.getState().start();
    const projects = [p("a")];
    send({ projects, active: "a" });
    expect(store.getState().closeAsked).toBe(false);
    send({ projects, active: "a", closeAsked: 1 });
    expect(store.getState().closeAsked).toBe(true);
    store.getState().keepOpen();
    // The same value again (any later snapshot carries it) asks nothing.
    send({ projects, active: "a", closeAsked: 1 });
    expect(store.getState().closeAsked).toBe(false);
    send({ projects, active: "a", closeAsked: 2 });
    expect(store.getState().closeAsked).toBe(true);
    const order: string[] = [];
    vi.mocked(services.drafts).mockImplementation(
      async (list) => void order.push(`drafts ${list.length}`),
    );
    vi.mocked(services.close).mockImplementation(async () => void order.push("close"));
    await store.getState().closeDiscarding();
    // None reported before the close, so the backend lets it close.
    expect(order).toEqual(["drafts 0", "close"]);
    expect(store.getState().closeAsked).toBe(false);
  });

  it("hands a file link to the main window and keeps why it failed (T-M7-07)", async () => {
    const { store, services } = setup();
    await store.getState().openFile("a", "src/main.rs", 12);
    expect(services.openFile).toHaveBeenCalledWith("a", "src/main.rs", 12);
    expect(store.getState().fileError).toBeNull();
    vi.mocked(services.openFile).mockRejectedValueOnce(
      new Error("not a file path inside the project"),
    );
    await store.getState().openFile("a", "../x", null);
    expect(store.getState().fileError).toBe(
      "Could not open ../x in Kodare: not a file path inside the project",
    );
  });

  it("opens the auto mode setting in the main window and keeps why it failed (T-INV-48)", async () => {
    expect(setup().store.getState().canOpenSettings).toBe(false);
    const openSettings = vi.fn(async (_projectId: string) => undefined);
    const { store } = setup({ openSettings });
    expect(store.getState().canOpenSettings).toBe(true);
    await store.getState().openSettings("a");
    expect(openSettings).toHaveBeenCalledWith("a");
    expect(store.getState().fileError).toBeNull();
    openSettings.mockRejectedValueOnce(new Error("Kodare's main window is not ready"));
    await store.getState().openSettings("a");
    expect(store.getState().fileError).toBe(
      "Could not open Settings in Kodare: Kodare's main window is not ready",
    );
  });
});
