// TASK-000103 — Settings › Project › Editor (DEC-000049): the project's own indentation, shown as every setting a
// project may override ("Default: …" with the global value, "Use the default" while the project sets its own),
// written to the project's files (null removes the key), a refusal said and the field put back.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IndentWith, SharedConfig } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import type { SaveState } from "./GeneralSettings";
import {
  PROJECT_INDENT_AT,
  PROJECT_TAB_WIDTH_AT,
  ProjectIndentSettings,
} from "./ProjectIndentSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";

afterEach(cleanup);

function setup(
  documents: SharedConfig["documents"],
  global: { indentWith: IndentWith; tabWidth: number } = { indentWith: "auto", tabWidth: 4 },
) {
  const store = createProjectSettingsStore();
  setProjectSettings(store, "p1", {
    github: { notifications: true, showOwner: true },
    version: "v1",
    shared: {
      sources: {},
      movable: [],
      exclude: [],
      gitignore: { state: "shared" },
      layout: null,
      ...(documents !== undefined ? { documents } : {}),
    },
  });
  const write = vi.fn(async (_id: string, _patch: unknown, _baseline: string | null) => undefined);
  const services: ProjectSettingsServices = { store, name: () => "alpha", write };
  const onState = vi.fn((_state: SaveState, _at: string) => {});
  render(
    <ProjectIndentSettings projectId="p1" services={services} global={global} onState={onState} />,
  );
  const select = () =>
    screen.getByRole("combobox", { name: "Indent with in this project" }) as HTMLSelectElement;
  const width = () =>
    screen.getByRole("spinbutton", { name: "Tab width in this project" }) as HTMLInputElement;
  return { write, onState, select, width };
}

describe("ProjectIndentSettings", () => {
  it("not set in the project: the global values, said as the default, and no Use the default", () => {
    const { select, width } = setup(
      { indentWith: null, tabWidth: null },
      { indentWith: "spaces", tabWidth: 8 },
    );
    expect(select().value).toBe("spaces");
    expect(width().value).toBe("8");
    expect(screen.getByText("Default: Spaces")).toBeInTheDocument();
    expect(screen.getByText("Default: 8")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /use the default/i })).toBeNull();
  });

  it("an older backend without the indentation shows the defaults", () => {
    const { select, width } = setup(undefined);
    expect(select().value).toBe("auto");
    expect(width().value).toBe("4");
    expect(screen.getByText("Default: Automatic")).toBeInTheDocument();
  });

  it("set in the project: its own values with Use the default, which removes each key", async () => {
    const { select, width, write, onState } = setup({ indentWith: "tabs", tabWidth: 2 });
    expect(select().value).toBe("tabs");
    expect(width().value).toBe("2");
    expect(screen.getByText("Default: Automatic")).toBeInTheDocument();
    expect(screen.getByText("Default: 4")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Indent with: use the default" }));
    });
    expect(write).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "documents.indentWith", value: null }],
      "v1",
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tab width: use the default" }));
    });
    expect(write).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "documents.tabWidth", value: null }],
      "v1",
    );
    expect(onState).toHaveBeenCalledWith({ kind: "saved" }, PROJECT_INDENT_AT);
    expect(onState).toHaveBeenCalledWith({ kind: "saved" }, PROJECT_TAB_WIDTH_AT);
  });

  it("writes a choice and a width against the files as read", async () => {
    const { select, width, write } = setup({ indentWith: null, tabWidth: null });
    await act(async () => {
      fireEvent.change(select(), { target: { value: "spaces" } });
    });
    expect(write).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "documents.indentWith", value: "spaces" }],
      "v1",
    );
    await act(async () => {
      fireEvent.change(width(), { target: { value: "2" } });
      fireEvent.blur(width());
    });
    expect(write).toHaveBeenLastCalledWith("p1", [{ key: "documents.tabWidth", value: 2 }], "v1");
  });

  it("a width that is no whole number is not written; a refusal is said and the field put back", async () => {
    const { width, write, onState } = setup({ indentWith: null, tabWidth: 3 });
    await act(async () => {
      fireEvent.change(width(), { target: { value: "2.5" } });
      fireEvent.blur(width());
    });
    expect(write).not.toHaveBeenCalled();
    expect(onState).toHaveBeenLastCalledWith(
      { kind: "failed", message: "Not saved: must be a whole number" },
      PROJECT_TAB_WIDTH_AT,
    );
    write.mockRejectedValueOnce(
      new IpcError("Invalid", "documents.tabWidth must be between 1 and 16"),
    );
    await act(async () => {
      fireEvent.change(width(), { target: { value: "40" } });
      fireEvent.blur(width());
    });
    expect(onState).toHaveBeenLastCalledWith(
      { kind: "failed", message: "Not saved: documents.tabWidth must be between 1 and 16" },
      PROJECT_TAB_WIDTH_AT,
    );
    expect(width().value).toBe("3");
  });
});
