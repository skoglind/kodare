import { describe, expect, it, vi } from "vitest";
import type { WatchBatch } from "../ipc/types";
import type { ProjectStoreApi } from "../state/projectStore";
import type { ProjectSession } from "./projectSession";
import { createWatching, isProjectSettingsPath } from "./watching";

const emitter = () => ({ emit: vi.fn() });

function setup() {
  let onBatch: (batch: WatchBatch) => void = () => {};
  const session = {
    id: "p1",
    disposed: false,
    watch: { sent: null, timer: null, dirs: new Set(), files: new Set(), retries: 0 },
    folderChanges: emitter(),
    fileChanges: emitter(),
    gitChanges: emitter(),
    aiwsFileChanges: emitter(),
    aiwsFolderChanges: emitter(),
  } as unknown as ProjectSession;
  const store = {
    getState: () => ({ projects: [] }),
    subscribe: () => () => {},
  } as unknown as ProjectStoreApi;
  const projectSettingsChanged = vi.fn();
  createWatching({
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
  const report = (paths: string[]) =>
    onBatch({ projects: [{ id: "p1", paths }], globalSettings: false, rescan: false });
  return { report, projectSettingsChanged };
}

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
