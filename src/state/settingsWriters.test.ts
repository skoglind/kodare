import { describe, expect, it, vi } from "vitest";
import { IpcError, type EffectiveSettings } from "../ipc/types";
import { createProjectSettingsStore, setProjectSettings } from "./projectSettingsStore";
import { createSettingsWriters } from "./settingsWriters";
import { createGlobalSettingsStore } from "./settingsStore";

/** Two files that refuse a write against another version than their own. */
function setup() {
  const files: Record<string, { version: number; values: Record<string, unknown> }> = {
    global: { version: 1, values: {} },
    p1: { version: 1, values: { "workspace.widgets": [] } },
  };
  const write = async (
    name: string,
    patch: { key: string; value: unknown }[],
    baseline: string | null,
  ) => {
    await new Promise((r) => setTimeout(r, 2));
    const file = files[name]!;
    if (baseline !== `v${file.version}`) throw new IpcError("Changed", "The file changed");
    for (const { key, value } of patch) file.values[key] = value;
    return `v${++file.version}`;
  };
  const globalStore = createGlobalSettingsStore();
  const projectStore = createProjectSettingsStore();
  const settingsOf = (name: string) =>
    ({
      workspace: { widgets: files[name]!.values["workspace.widgets"] },
    }) as unknown as EffectiveSettings;
  const reloadGlobal = vi.fn(async () =>
    globalStore.setState({
      settings: settingsOf("global"),
      version: `v${files.global!.version}`,
    }),
  );
  const checkProject = vi.fn(async (id: string) =>
    setProjectSettings(projectStore, id, {
      settings: settingsOf(id),
      version: `v${files[id]!.version}`,
    }),
  );
  void reloadGlobal();
  void checkProject("p1");
  const writers = createSettingsWriters({
    ipc: {
      settingsWriteGlobal: (patch, baseline) => write("global", patch, baseline),
      settingsWriteProject: (id, patch, baseline) => write(id, patch, baseline),
    },
    globalStore,
    projectStore,
    reloadGlobal,
    checkProject,
  });
  return { files, writers, reloadGlobal };
}

describe("saves of the settings files", () => {
  it("two at once are both on disk, in the global file and in a project's", async () => {
    const { files, writers } = setup();
    await Promise.all([
      writers.global([{ key: "appearance.zoom", value: 125 }]),
      writers.globalBy(async () => {
        files.global!.values["terminal.fontSize"] = 15;
        return `v${++files.global!.version}`;
      }),
      writers.global([{ key: "documents.keepDrafts", value: true }]),
      writers.project("p1", [{ key: "claude.maxAgents", value: 2 }]),
      writers.project("p1", [{ key: "terminal.onClose", value: "keep" }]),
    ]);
    expect(files.global!.values).toEqual({
      "appearance.zoom": 125,
      "terminal.fontSize": 15,
      "documents.keepDrafts": true,
    });
    expect(files.p1!.values).toMatchObject({ "claude.maxAgents": 2, "terminal.onClose": "keep" });
  });

  it("a file somebody else has changed is refused and read again, and does not stop the next save", async () => {
    const { files, writers, reloadGlobal } = setup();
    files.global!.version = 7;
    files.p1!.version = 7;
    const zoom = (value: number) => writers.global([{ key: "appearance.zoom", value }]);
    const agents = (value: number) => writers.project("p1", [{ key: "claude.maxAgents", value }]);
    await expect(zoom(125)).rejects.toMatchObject({ kind: "Changed" });
    await expect(agents(2)).rejects.toMatchObject({ kind: "Changed" });
    expect(files.global!.values).toEqual({});
    expect(files.p1!.values).not.toHaveProperty("claude.maxAgents");
    expect(reloadGlobal).toHaveBeenCalledTimes(2);
    await zoom(150);
    await agents(3);
    expect(files.global!.values["appearance.zoom"]).toBe(150);
    expect(files.p1!.values["claude.maxAgents"]).toBe(3);
  });
});
