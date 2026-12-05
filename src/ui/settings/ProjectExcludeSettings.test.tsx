// T-INV-76 — Settings › This project › Excluded files (SET-07, D-198): the project's own exclude patterns, where they
// come from, written one pattern per line (an emptied field removes the key), a refusal said and the field put back.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SharedConfig } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import type { SaveState } from "./GeneralSettings";
import { PROJECT_EXCLUDE_AT, ProjectExcludeSettings } from "./ProjectExcludeSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";

afterEach(cleanup);

function setup(shared: Partial<SharedConfig> | null, global: string[] = ["target"]) {
  const store = createProjectSettingsStore();
  setProjectSettings(store, "p1", {
    github: { notifications: true, showOwner: true },
    version: "v1",
    shared:
      shared === null
        ? null
        : {
            sources: {},
            movable: [],
            exclude: [],
            gitignore: { state: "shared" },
            layout: null,
            ...shared,
          },
  });
  const write = vi.fn(async (_id: string, _patch: unknown, _baseline: string | null) => undefined);
  const services: ProjectSettingsServices = { store, name: () => "alpha", write };
  const onState = vi.fn((_state: SaveState, _at: string) => {});
  render(
    <ProjectExcludeSettings projectId="p1" services={services} global={global} onState={onState} />,
  );
  const field = () =>
    screen.getByRole("textbox", {
      name: "Excluded patterns in this project",
    }) as HTMLTextAreaElement;
  const enter = async (text: string) => {
    await act(async () => {
      fireEvent.change(field(), { target: { value: text } });
      fireEvent.blur(field());
    });
  };
  return { write, onState, field, enter };
}

describe("ProjectExcludeSettings", () => {
  it("shows the project's own patterns; the hint points to the global ones shown above them", () => {
    const { field } = setup({
      exclude: ["dist", "coverage"],
      sources: { "explorer.exclude": "shared" },
    });
    expect(field().value).toBe("dist\ncoverage");
    // TASK-000112: the global patterns are a read-only row of their own above (SettingsView).
    expect(screen.getByText("One glob per line, added to the ones above")).toBeInTheDocument();
    // DEC-000051: no "Now: …" sentence (Advanced › Where each value comes from says it).
    expect(screen.queryByText(/Now:/)).toBeNull();
  });

  it("writes one pattern per line against the files as read; an emptied field removes the key", async () => {
    const { write, onState, enter } = setup({ exclude: ["dist"] });
    await enter(" dist \n\nbuild/**\n");
    expect(write).toHaveBeenCalledWith(
      "p1",
      [{ key: "explorer.exclude", value: ["dist", "build/**"] }],
      "v1",
    );
    expect(onState).toHaveBeenLastCalledWith({ kind: "saved" }, PROJECT_EXCLUDE_AT);
    await enter("  \n");
    expect(write).toHaveBeenLastCalledWith("p1", [{ key: "explorer.exclude", value: null }], "v1");
  });

  it("a refused write is said and the field shows the file's patterns again", async () => {
    const { write, onState, enter, field } = setup({ exclude: ["dist"] });
    write.mockRejectedValueOnce(
      new IpcError("Invalid", 'explorer.exclude pattern "[" was ignored'),
    );
    await enter("[");
    expect(onState).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "failed" }),
      PROJECT_EXCLUDE_AT,
    );
    expect(field().value).toBe("dist");
  });

  it("is not shown before the project's files are read", () => {
    setup(null);
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
