import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StatuslineStatus } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import type { SettingsViewServices } from "./services";
import { SettingsView } from "./SettingsView";

describe("Claude usage", () => {
  const status = (over: Partial<StatuslineStatus> = {}): StatuslineStatus => ({
    path: "/home/u/.claude/settings.json",
    note: null,
    backupDir: "/home/u/.config/kodare/backups/claude-settings",
    installed: false,
    otherPath: false,
    restores: null,
    recordMissing: false,
    current: '{\n  "type": "command",\n  "command": "mine"\n}',
    proposed: '{\n  "type": "command",\n  "command": "\'/opt/kodare\' statusline"\n}',
    version: "v1",
    problem: null,
    ...over,
  });

  function show(first: StatuslineStatus) {
    const usage = {
      status: vi.fn(async () => first),
      install: vi.fn(async (_v: string | null) => status({ installed: true, version: "v2" })),
    };
    const services = { store: createGlobalSettingsStore(), write: vi.fn(), usage };
    render(<SettingsView services={services as unknown as SettingsViewServices} />);
    return { usage, section: () => screen.getByRole("region", { name: "Claude usage" }) };
  }

  it("shows the change before installing; Install sends the version shown", async () => {
    const { usage, section } = show(status());
    await waitFor(() => expect(section()).toHaveTextContent("Not installed"));
    fireEvent.click(within(section()).getByRole("button", { name: "Install…" }));
    const dialog = await screen.findByRole("dialog", { name: "Install the statusline command" });
    expect(dialog).toHaveTextContent("Backup: /home/u/.config/kodare/backups/claude-settings");
    expect(
      within(dialog).getByRole("option", { name: /^removed.*"command": "mine"/i }),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("option", { name: /^added.*'\/opt\/kodare' statusline/i }),
    ).toBeVisible();
    // A refusal is said where the answer was given.
    usage.install.mockRejectedValueOnce(new IpcError("Changed", "the settings changed"));
    const install = () => within(dialog).getByRole("button", { name: "Install" });
    await act(async () => fireEvent.click(install()));
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
      "the settings changed",
    ]);
    expect(within(dialog).getByRole("alert")).toBeVisible();
    await act(async () => fireEvent.click(install()));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(usage.install).toHaveBeenCalledWith("v1");
    expect(section()).toHaveTextContent("Installed");
    expect(within(section()).getByRole("button", { name: "Remove" })).toBeTruthy();
  });
});
