// T-M7-06 — the main window tells the backend its open projects and active tab (the Inbox window follows them).
import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { opened } from "../test/fixtures";
import type { OpenProject } from "../state/projects";
import { isInboxPage } from "./mode";
import { syncInboxProjects } from "./sync";

const project = (id: string, root: string): OpenProject => {
  const r = opened(id, root);
  return {
    id: r.id,
    root: r.root,
    name: r.name,
    projectId: r.projectId,
    persistent: true,
    state: r.state!,
  };
};

describe("syncInboxProjects", () => {
  it("sends the tabs and the active one now and on every change, not twice the same", async () => {
    const store = createStore<{
      projects: OpenProject[];
      activeId: string | null;
      other: number;
    }>(() => ({ projects: [project("s1", "/home/u/a")], activeId: "s1", other: 0 }));
    const send = vi.fn(async () => undefined);
    const stop = syncInboxProjects(store, send);
    await Promise.resolve();
    expect(send).toHaveBeenLastCalledWith([{ id: "s1", name: "a", root: "/home/u/a" }], "s1");
    store.setState({ other: 1 });
    store.setState({ projects: [...store.getState().projects] });
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
    store.setState({
      projects: [project("s1", "/home/u/a"), project("s2", "/home/u/b")],
      activeId: "s2",
    });
    await Promise.resolve();
    expect(send).toHaveBeenLastCalledWith(
      [
        { id: "s1", name: "a", root: "/home/u/a" },
        { id: "s2", name: "b", root: "/home/u/b" },
      ],
      "s2",
    );
    stop();
    store.setState({ activeId: "s1" });
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("a failing send never breaks the main window", async () => {
    const store = createStore(() => ({ projects: [] as OpenProject[], activeId: null }));
    const send = vi.fn(() => {
      throw new Error("not allowed");
    });
    expect(() => syncInboxProjects(store, send)).not.toThrow();
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("isInboxPage", () => {
  it("is the page the backend opens the window on", () => {
    expect(isInboxPage("?mode=inbox")).toBe(true);
    expect(isInboxPage("")).toBe(false);
    expect(isInboxPage("?mode=main")).toBe(false);
  });

  it("with `ready`, sends nothing before the start-up projects are open (T-INV-07, WB-41)", async () => {
    const store = createStore<{ projects: OpenProject[]; activeId: string | null }>(() => ({
      projects: [],
      activeId: null,
    }));
    const send = vi.fn(async () => undefined);
    let open = () => {};
    const ready = new Promise<void>((r) => (open = r));
    syncInboxProjects(store, send, ready);
    await Promise.resolve();
    // A reloaded main page starts empty: that list must never reach the Inbox window.
    expect(send).not.toHaveBeenCalled();
    store.setState({ projects: [project("s1", "/home/u/a")], activeId: "s1" });
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
    open();
    await ready;
    await Promise.resolve();
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith([{ id: "s1", name: "a", root: "/home/u/a" }], "s1");
  });

  it("stopped before `ready`, it never sends", async () => {
    const store = createStore<{ projects: OpenProject[]; activeId: string | null }>(() => ({
      projects: [project("s1", "/home/u/a")],
      activeId: "s1",
    }));
    const send = vi.fn(async () => undefined);
    const stop = syncInboxProjects(store, send, Promise.resolve());
    stop();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
  });
});
