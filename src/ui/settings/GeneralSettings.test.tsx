import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IpcError } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createAutosave } from "./fields";
import { GeneralSettings } from "./GeneralSettings";
import { effectiveSettings } from "../../test/settingsFixtures";

describe("Keep drafts", () => {
  function setup(keepDrafts: boolean) {
    const store = createGlobalSettingsStore();
    store.setState({ settings: effectiveSettings({ documents: { keepDrafts } }), version: "g1" });
    const write = vi.fn(async (_patch: unknown) => undefined);
    const clearDrafts = vi.fn(async () => undefined);
    const services = { store, write, clearDrafts };
    render(
      <GeneralSettings
        services={services}
        save={createAutosave(services)}
        onState={() => undefined}
        part="documents"
      />,
    );
    const box = screen.getByRole("checkbox", { name: "Keep drafts" });
    const press = (name: string) =>
      act(async () => fireEvent.click(screen.getByRole("button", { name })));
    return { write, clearDrafts, box, press };
  }

  it("turned off, it asks first, Cancel focused; the drafts go only after that and the save", async () => {
    const { write, clearDrafts, box, press } = setup(true);
    fireEvent.click(box);
    const ask = screen.getByRole("group", { name: "Turn off drafts" });
    expect(ask).toHaveTextContent("Delete the drafts of every project?");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await press("Cancel");
    expect(box).toBeChecked();
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(box);
    write.mockRejectedValueOnce(new IpcError("Changed", "settings.json changed on disk"));
    await press("Delete drafts");
    expect(clearDrafts).not.toHaveBeenCalled();
    fireEvent.click(box);
    await press("Delete drafts");
    expect(write).toHaveBeenLastCalledWith([{ key: "documents.keepDrafts", value: false }]);
    expect(clearDrafts).toHaveBeenCalledTimes(1);
  });
});
