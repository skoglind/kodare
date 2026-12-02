// T-INV-70 (STAB-24) — General settings on their own (source 14, F14-13, AC-M9-03): a field saved when it loses focus
// or on Enter, against the file as last read; a value refused here (not a number) or by the backend (invalid, or the
// file changed on disk) is said and nothing else is written. SettingsView.test.tsx covers the whole view.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IpcError, type EffectiveSettings } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createAutosave, GeneralSettings, Note, Row, Sub, type SaveState } from "./GeneralSettings";

/** The settings the Terminals part reads. */
const settings = {
  terminal: {
    fontSize: 13,
    scrollback: 10000,
    shell: null,
    prompt: "> ",
    focusReturn: true,
    fontFamily: "",
    cursorStyle: "block",
    cursorBlink: true,
  },
  appearance: { theme: "dark", zoom: 100 },
} as unknown as EffectiveSettings;

function setup() {
  const store = createGlobalSettingsStore();
  store.setState({ settings, version: "g1" });
  const write = vi.fn(async (_patch: unknown, _baseline: string | null) => undefined);
  const services = { store, write };
  const states: SaveState[] = [];
  render(
    <GeneralSettings
      services={services}
      save={createAutosave(services)}
      onState={(s) => states.push(s)}
      part="terminal"
    />,
  );
  const field = (name: string) => screen.getByRole("spinbutton", { name });
  const enter = async (name: string, value: string) => {
    fireEvent.change(field(name), { target: { value } });
    await act(async () => fireEvent.blur(field(name)));
  };
  return { write, states, field, enter };
}

describe("GeneralSettings", () => {
  it("saves a changed number when the field loses focus, against the version last read", async () => {
    const { write, states, enter, field } = setup();
    expect(field("Font size")).toHaveValue(13);
    await enter("Font size", "14");
    expect(write).toHaveBeenCalledWith([{ key: "terminal.fontSize", value: 14 }], "g1");
    expect(states).toEqual([{ kind: "saving" }, { kind: "saved" }]);
    // Unchanged: nothing is written.
    await act(async () => fireEvent.blur(field("Scrollback lines")));
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("refuses a value that is not a number without writing it", async () => {
    const { write, states, enter } = setup();
    await enter("Scrollback lines", "");
    expect(states).toEqual([{ kind: "failed", message: "Not saved: must be a number" }]);
    expect(write).not.toHaveBeenCalled();
  });

  it("says a value the backend refuses, and a file changed on disk since it was read", async () => {
    const { write, states, enter } = setup();
    write.mockRejectedValueOnce(
      new IpcError("Invalid", "terminal.fontSize must be between 6 and 72"),
    );
    await enter("Font size", "200");
    expect(states.at(-1)).toEqual({
      kind: "failed",
      message: "Not saved: terminal.fontSize must be between 6 and 72",
    });
    write.mockRejectedValueOnce(new IpcError("Changed", "settings.json changed on disk"));
    await enter("Scrollback lines", "500");
    expect(states.at(-1)).toEqual({
      kind: "failed",
      message:
        "settings.json changed on disk. The view now shows the file as it is; change the value again.",
    });
  });

  it("Enter saves at once; Esc puts the file's value back", async () => {
    const { write, field } = setup();
    fireEvent.change(field("Font size"), { target: { value: "15" } });
    await act(async () => fireEvent.keyDown(field("Font size"), { key: "Enter" }));
    expect(write).toHaveBeenLastCalledWith([{ key: "terminal.fontSize", value: 15 }], "g1");
    fireEvent.change(field("Scrollback lines"), { target: { value: "7" } });
    fireEvent.keyDown(field("Scrollback lines"), { key: "Escape" });
    expect(field("Scrollback lines")).toHaveValue(10000);
  });
});

// TASK-000089: a setting says in a few words what it does; the longer explanation is behind its "?".
describe("the longer explanation behind a setting's ?", () => {
  it("a row shows its hint; the ? is a tooltip and, clicked, shows the text below", () => {
    render(
      <Row label="Zoom" hint="Every Kodare window" more="Keys: Ctrl+= / Ctrl+-.">
        <input aria-label="Zoom" />
      </Row>,
    );
    expect(screen.getByText("Every Kodare window")).toBeVisible();
    const more = screen.getByRole("button", { name: "More about Zoom" });
    expect(more).toHaveAttribute("title", "Keys: Ctrl+= / Ctrl+-.");
    expect(more).toHaveAttribute("aria-expanded", "false");
    const text = document.getElementById(more.getAttribute("aria-controls")!)!;
    expect(text).toHaveTextContent("Keys: Ctrl+= / Ctrl+-.");
    expect(text).not.toBeVisible();
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(text).toBeVisible();
    fireEvent.click(more);
    expect(text).not.toBeVisible();
  });

  it("no ? without a longer explanation", () => {
    render(
      <Row label="Cursor">
        <input aria-label="Cursor" />
      </Row>,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a subgroup and a note have one too", () => {
    render(
      <Sub id="s" title="Claude usage" more="Kodare reads it from the statusline.">
        <Note about="the token" more="Kept per site.">
          Never shown again.
        </Note>
      </Sub>,
    );
    fireEvent.click(screen.getByRole("button", { name: "More about Claude usage" }));
    expect(screen.getByText("Kodare reads it from the statusline.")).toBeVisible();
    expect(screen.getByText("Kept per site.")).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "More about the token" }));
    expect(screen.getByText("Kept per site.")).toBeVisible();
  });
});
