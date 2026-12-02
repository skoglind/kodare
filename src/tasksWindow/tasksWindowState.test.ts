// T-TASK-e — the Tasks window's state: which project it shows, following the active tab unless pinned, open
// requests (by project and by command-line root), options and a card's task opened in the main window.
import { describe, expect, it, vi } from "vitest";
import type { InboxProject, TasksWindowSnapshot } from "../ipc/types";
import { createTasksWindowState, currentProject } from "./tasksWindowState";

const project = (id: string, name = id): InboxProject => ({ id, name, root: `/home/u/${name}` });

const snapshot = (over: Partial<TasksWindowSnapshot> = {}): TasksWindowSnapshot => ({
  projects: [project("s1"), project("s2")],
  active: "s1",
  request: null,
  alwaysOnTop: false,
  reopenAtStart: false,
  ...over,
});

function setup() {
  const services = {
    listen: vi.fn(async () => undefined),
    setOptions: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    openTask: vi.fn(async () => undefined),
  };
  return { win: createTasksWindowState(services), services };
}

describe("Tasks window state", () => {
  it("follows the active tab until a project is chosen; Follow again shows the active one", () => {
    const { win } = setup();
    win.getState().apply(snapshot());
    expect(win.getState().current).toBe("s1");
    win.getState().apply(snapshot({ active: "s2" }));
    expect(win.getState().current).toBe("s2");
    win.getState().choose("s1");
    expect(win.getState()).toMatchObject({ current: "s1", pinned: true });
    win.getState().apply(snapshot({ active: "s2" }));
    expect(win.getState().current).toBe("s1");
    win.getState().setPinned(false);
    expect(win.getState()).toMatchObject({ current: "s2", pinned: false });
  });

  it("acts on each open request once; a root waits until that project is open", () => {
    const { win } = setup();
    win.getState().apply(snapshot({ request: { seq: 1, projectId: "s2", root: null } }));
    expect(win.getState()).toMatchObject({ current: "s2", pinned: true });
    // The same request again is not acted on: following again stays.
    win.getState().setPinned(false);
    win.getState().apply(snapshot({ request: { seq: 1, projectId: "s2", root: null } }));
    expect(win.getState().current).toBe("s1");
    win.getState().apply(snapshot({ request: { seq: 2, projectId: null, root: "/home/u/s3" } }));
    expect(win.getState().current).toBe("s1");
    win.getState().apply(
      snapshot({
        projects: [project("s1"), project("s2"), project("s3")],
        request: { seq: 2, projectId: null, root: "/home/u/s3" },
      }),
    );
    expect(win.getState()).toMatchObject({ current: "s3", pinned: true });
  });

  it("a closed project goes back to the active one, or none", () => {
    const { win } = setup();
    win.getState().apply(snapshot());
    win.getState().choose("s2");
    win.getState().apply(snapshot({ projects: [project("s1")] }));
    expect(win.getState()).toMatchObject({ current: "s1", pinned: false });
    win.getState().apply(snapshot({ projects: [], active: null }));
    expect(currentProject(win.getState())).toBeNull();
  });

  it("options are applied, and put back when the backend refuses", async () => {
    const { win, services } = setup();
    await win.getState().setOptions({ alwaysOnTop: true });
    expect(services.setOptions).toHaveBeenLastCalledWith(true, false);
    services.setOptions.mockRejectedValueOnce({ kind: "Io", message: "no" });
    await win.getState().setOptions({ reopenAtStart: true });
    expect(win.getState()).toMatchObject({
      alwaysOnTop: true,
      reopenAtStart: false,
      optionsError: "no",
    });
  });

  it("opens a card's task in the shown project; a failure is kept", async () => {
    const { win, services } = setup();
    await win.getState().openTask("TASK-000001");
    expect(services.openTask).not.toHaveBeenCalled();
    win.getState().apply(snapshot());
    await win.getState().openTask("TASK-000001");
    expect(services.openTask).toHaveBeenCalledWith("s1", "TASK-000001");
    services.openTask.mockRejectedValueOnce({
      kind: "Unavailable",
      message: "Kodare's main window is not ready",
    });
    await win.getState().openTask("TASK-000002");
    expect(win.getState().openError).toBe(
      "Could not open TASK-000002 in Kodare: Kodare's main window is not ready",
    );
  });

  it("start subscribes once; a failed channel is the link's state", async () => {
    const { win, services } = setup();
    await Promise.all([win.getState().start(), win.getState().start()]);
    expect(services.listen).toHaveBeenCalledTimes(1);
    expect(win.getState().link).toEqual({ kind: "live" });
    const other = setup();
    other.services.listen.mockRejectedValueOnce({ kind: "Io", message: "gone" });
    await other.win.getState().start();
    expect(other.win.getState().link).toEqual({ kind: "failed", message: "gone" });
  });
});
