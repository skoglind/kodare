// F14-18 — the Claude widget: facts from the snapshot; model / effort dropdowns and Compact type slash commands
// (T-CHG-19).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ClaudeStatus, EffectiveSettings, UsageSnapshot } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import { claudeWidget, sessionFacts, stateLabel } from "./ClaudeWidget";

const SNAP: UsageSnapshot = {
  capturedAt: 1,
  sessionId: "s",
  fiveHour: null,
  sevenDay: null,
  model: "Opus 5.5",
  effort: "high",
  contextUsed: 41.6,
};

async function show(
  snap: UsageSnapshot | null = SNAP,
  hook: ClaudeStatus | null = null,
  send = vi.fn(async (_p: string, _line: string) => undefined),
) {
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "claude", visible: true }] },
    } as unknown as EffectiveSettings,
  });
  const view = render(
    <WorkspacePanel
      projectId="p1"
      services={{
        widgets: [
          claudeWidget({
            snapshot: createSource({ fetch: async () => ({ snapshot: snap }), interval: null }),
            send,
            hookStatus: () => hook,
          }),
        ],
        settings,
        openFile: vi.fn(),
      }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { send, view, section: screen.getByRole("region", { name: /Claude/ }) };
}

describe("Claude widget (F14-18, T-CHG-19)", () => {
  const value = (select: HTMLElement) =>
    (select as HTMLSelectElement).selectedOptions[0]!.textContent;

  it("the model and effort dropdowns show what Claude Code runs; context; no Remote Control, no /btw", async () => {
    const { section } = await show();
    const w = within(section);
    expect(value(w.getByRole("combobox", { name: "Model" }))).toBe("Opus 5.5");
    expect(value(w.getByRole("combobox", { name: "Effort" }))).toBe("high");
    expect(section).toHaveTextContent("42% used");
    expect(section).not.toHaveTextContent(/Remote Control/i);
    expect(w.queryByRole("textbox")).toBeNull();
    expect(w.queryByRole("button", { name: /Switch|Ask|Remote/ })).toBeNull();
  });

  it("choosing a model or an effort types /model or /effort at once; the dropdown shows the switch", async () => {
    const { section, send } = await show();
    const w = within(section);
    await act(async () =>
      fireEvent.change(w.getByRole("combobox", { name: "Model" }), { target: { value: "sonnet" } }),
    );
    expect(send).toHaveBeenLastCalledWith("p1", "/model sonnet");
    expect(value(w.getByRole("combobox", { name: "Model" }))).toBe("Opus 5.5 → sonnet…");
    expect(w.getByRole("status")).toHaveTextContent("Typed /model sonnet");
    await act(async () =>
      fireEvent.change(w.getByRole("combobox", { name: "Effort" }), { target: { value: "max" } }),
    );
    expect(send).toHaveBeenLastCalledWith("p1", "/effort max");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("a refused send leaves the dropdown on the running value and says why", async () => {
    const send = vi.fn(async (_p: string, _line: string): Promise<undefined> => {
      throw new Error("Your unsent text is in Claude Code's prompt; nothing was typed");
    });
    const { section } = await show(SNAP, null, send);
    const w = within(section);
    await act(async () =>
      fireEvent.change(w.getByRole("combobox", { name: "Effort" }), { target: { value: "low" } }),
    );
    expect(send).toHaveBeenCalledWith("p1", "/effort low");
    expect(value(w.getByRole("combobox", { name: "Effort" }))).toBe("high");
    expect(w.getByRole("alert")).toHaveTextContent("unsent text");
  });

  it("while a send waits for the safe-send rules, the controls wait too", async () => {
    let done: () => void = () => {};
    const send = vi.fn(
      (_p: string, _line: string) => new Promise<undefined>((r) => (done = () => r(undefined))),
    );
    const { section } = await show(SNAP, null, send);
    const w = within(section);
    await act(async () =>
      fireEvent.change(w.getByRole("combobox", { name: "Model" }), { target: { value: "haiku" } }),
    );
    expect(w.getByRole("combobox", { name: "Model" })).toBeDisabled();
    expect(w.getByRole("combobox", { name: "Effort" })).toBeDisabled();
    expect(w.getByRole("button", { name: "Compact" })).toBeDisabled();
    expect(value(w.getByRole("combobox", { name: "Model" }))).toBe("Opus 5.5 → haiku…");
    await act(async () => done());
    expect(w.getByRole("button", { name: "Compact" })).toBeEnabled();
  });

  it("Compact is one button that types /compact; unknown model still lets you choose", async () => {
    const { section, send } = await show(null);
    const w = within(section);
    expect(section).toHaveTextContent("install the usage hook");
    expect(value(w.getByRole("combobox", { name: "Model" }))).toBe("unknown");
    expect(value(w.getByRole("combobox", { name: "Effort" }))).toBe("unknown");
    await act(async () => fireEvent.click(w.getByRole("button", { name: "Compact" })));
    expect(send).toHaveBeenLastCalledWith("p1", "/compact");
    await act(async () =>
      fireEvent.change(w.getByRole("combobox", { name: "Model" }), { target: { value: "opus" } }),
    );
    expect(send).toHaveBeenLastCalledWith("p1", "/model opus");
    send.mockRejectedValueOnce(
      new Error("Claude Code is not running in this project's Claude Code terminal"),
    );
    await act(async () => fireEvent.click(w.getByRole("button", { name: "Compact" })));
    expect(w.getByRole("alert")).toHaveTextContent("not running");
  });
});

describe("Claude widget with Claude Code's hooks (T-HOOK-02, H7)", () => {
  const hook = (over: Partial<ClaudeStatus> = {}): ClaudeStatus => ({
    state: "idle",
    event: "Stop",
    detail: null,
    sessionId: "s",
    backgroundTasks: null,
    at: 1,
    usage: null,
    ...over,
  });

  it("labels each state", () => {
    expect(stateLabel(null)).toBeNull();
    expect(stateLabel(hook())).toBe("waiting for you");
    expect(stateLabel(hook({ detail: "background" }))).toContain("background tasks");
    expect(stateLabel(hook({ state: "busy" }))).toBe("busy");
    expect(stateLabel(hook({ state: "asking" }))).toContain("asking you");
    expect(stateLabel(hook({ state: "ended" }))).toBe("ended");
    expect(stateLabel(hook({ state: "unknown", event: null }))).toContain("no event");
    expect(stateLabel(hook({ state: "unknown" }))).toContain("Esc or Ctrl+C");
  });

  it("shows only this session's model and context: its own snapshot, the shared one only when it is the same session", () => {
    const own = { ...SNAP, sessionId: "s", model: "Haiku 5.5" };
    const other = { ...SNAP, sessionId: "t" };
    expect(sessionFacts(SNAP, hook({ usage: own }))).toEqual({ facts: own, from: "session" });
    expect(sessionFacts(other, hook({ usage: own }))).toEqual({ facts: own, from: "session" });
    expect(sessionFacts(SNAP, hook())).toEqual({ facts: SNAP, from: "session" });
    // The shared snapshot is another session's: not shown as this project's.
    expect(sessionFacts(other, hook())).toEqual({ facts: null, from: "other" });
    expect(sessionFacts(other, hook({ usage: { ...own, sessionId: "old" } }))).toEqual({
      facts: null,
      from: "other",
    });
    expect(sessionFacts(null, hook())).toEqual({ facts: null, from: "other" });
    // No session known from hooks: the shared snapshot, marked as the latest of any session.
    expect(sessionFacts(SNAP, null)).toEqual({ facts: SNAP, from: "latest" });
    expect(sessionFacts(SNAP, hook({ sessionId: null }))).toEqual({ facts: SNAP, from: "latest" });
  });

  it("shows the state and says when the snapshot is another session's or of any session", async () => {
    const other = await show({ ...SNAP, sessionId: "t" }, hook({ state: "busy" }));
    expect(other.section).toHaveTextContent("Statebusy");
    expect(other.section).toHaveTextContent("another Claude Code session");
    expect(other.section).not.toHaveTextContent("Opus 5.5");
    other.view.unmount();
    const latest = await show(SNAP, null);
    expect(latest.section).not.toHaveTextContent("State");
    expect(latest.section).toHaveTextContent("Opus 5.5");
    expect(latest.section).toHaveTextContent("may be another project's");
    latest.view.unmount();
    const same = await show(SNAP, hook({ state: "asking" }));
    expect(same.section).toHaveTextContent("asking you");
    expect(same.section).toHaveTextContent("Opus 5.5");
    expect(same.section).not.toHaveTextContent("another");
  });
});
