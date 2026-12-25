import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type { UsageQuotaRules, UsageRules } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import type { UsageControlState } from "./usageControl";
import { effectiveSettings } from "../../test/settingsFixtures";
import { UsageRulesView } from "./UsageRulesView";

const QUOTA: UsageQuotaRules = {
  rows: [
    { from: 0, maxAgents: 10 },
    { from: 70, maxAgents: 2 },
    { from: 85, maxAgents: 0 },
    { from: 97, maxAgents: 0 },
  ],
  noNewAgents: 85,
  agentsFinish: 85,
  noNewTask: 85,
  mainStops: 97,
  afterReset: "resume",
};
const RULES: UsageRules = { mode: "enforce", computer: true, fiveHour: QUOTA, sevenDay: QUOTA };
const NAME = "5-hour quota: levels";

/** `save` gets the values written for the rules. */
function view() {
  const base = effectiveSettings();
  const store = createGlobalSettingsStore();
  store.setState({
    settings: effectiveSettings({ claude: { ...base.claude, usageRules: RULES } }),
    version: "g1",
  });
  const usageControl = createStore<UsageControlState>(() => ({ byProject: {} }));
  const save = vi.fn(async (_v: unknown): Promise<void> => undefined);
  const write = vi.fn((patch: unknown) => save((patch as { value: unknown }[])[0]!.value));
  render(<UsageRulesView projectId="p1" services={{ store, write, usageControl }} />);
  fireEvent.click(screen.getByRole("button", { name: "Change the levels" }));
  return save;
}
const lastRules = (save: ReturnType<typeof view>) => save.mock.lastCall![0] as UsageRules;

const five = () => within(screen.getByRole("table", { name: NAME }));
const radio = (name: string) => five().getByRole("radio", { name }) as HTMLInputElement;

describe("the usage rules tab", () => {
  it("keeps both of two quick edits", async () => {
    const save = view();
    let written = () => {};
    save.mockImplementationOnce(() => new Promise<void>((done) => (written = done)));
    const field = five().getByRole("spinbutton", { name: "5-hour quota, from 70 %: max agents" });
    fireEvent.change(field, { target: { value: "3" } });
    await act(async () => void fireEvent.blur(field));
    await act(async () => void fireEvent.click(radio("No new task is started from 70 %")));
    // The second waits for the first, whose result it builds on.
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => written());
    const last = lastRules(save).fiveHour;
    expect(save).toHaveBeenCalledTimes(2);
    expect([last.rows[1]!.maxAgents, last.noNewTask]).toEqual([3, 70]);
  });

  it("an edit after a refused one starts from what is in force", async () => {
    const save = view();
    save.mockRejectedValueOnce(new IpcError("Changed", "settings.json changed on disk"));
    const click = (name: string) => act(async () => void fireEvent.click(radio(name)));
    await click("No new task is started from 70 %");
    await click("The main session saves and stops from 85 %");
    expect(lastRules(save).fiveHour).toEqual({ ...QUOTA, mainStops: 85 });
  });
});
