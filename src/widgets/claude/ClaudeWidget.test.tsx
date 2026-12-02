// F14-18 — the Claude widget: facts from the snapshot; model / effort dropdowns and Compact type slash commands
// (T-CHG-19).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ClaudeStatus, EffectiveSettings, UsageSnapshot } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import {
  ageText,
  claudeWidget,
  EFFORTS,
  hooksSilent,
  isRunning,
  MODELS,
  NOTE_SHOWN_MS,
  sessionFacts,
  silentHooksNote,
  stateLabel,
  USAGE_HOOK_MOVED,
} from "./ClaudeWidget";
import { NO_HOOK_EVENT_MS, TESTED_CLAUDE_CODE } from "./claudeCompat";
import {
  clearSettingsSectionRequest,
  clearSettingsTabRequest,
  settingsTabRequest,
} from "../../ui/settings/fieldDrafts";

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
  focusTerminal = vi.fn(),
  openView = vi.fn(),
  running?: () => boolean,
  usageHookMoved?: () => boolean,
  lists?: { models: string[]; efforts: string[] },
  claudeVersion?: () => Promise<string | null>,
) {
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "claude", visible: true }] },
      claude: lists ?? { models: [...MODELS], efforts: [...EFFORTS] },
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
            focusTerminal,
            running,
            usageHookMoved,
            claudeVersion,
            settings,
          }),
        ],
        settings,
        openFile: vi.fn(),
        openView,
      }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return {
    send,
    focusTerminal,
    openView,
    view,
    section: screen.getByRole("region", { name: /Claude/ }),
  };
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
    expect(send).toHaveBeenLastCalledWith("p1", "/model sonnet", expect.any(AbortSignal));
    expect(value(w.getByRole("combobox", { name: "Model" }))).toBe("Opus 5.5 → sonnet…");
    expect(w.getByRole("status")).toHaveTextContent("Typed /model sonnet");
    await act(async () =>
      fireEvent.change(w.getByRole("combobox", { name: "Effort" }), { target: { value: "max" } }),
    );
    expect(send).toHaveBeenLastCalledWith("p1", "/effort max", expect.any(AbortSignal));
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
    expect(send).toHaveBeenCalledWith("p1", "/effort low", expect.any(AbortSignal));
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

  it("without the usage hook, Open Settings goes to Settings › Claude usage (T-INV-38, WB-34)", async () => {
    const { section, openView } = await show(null);
    fireEvent.click(within(section).getByRole("button", { name: "Open Settings" }), { detail: 1 });
    expect(openView).toHaveBeenCalledWith("p1", "settings");
    expect(settingsTabRequest.getState().section.p1).toEqual({
      tab: "global",
      id: "settings-usage",
      focus: false,
    });
    clearSettingsSectionRequest("p1");
    clearSettingsTabRequest("p1");
  });

  it("Compact is one button that types /compact; unknown model still lets you choose", async () => {
    const { section, send } = await show(null);
    const w = within(section);
    expect(section).toHaveTextContent("install the usage hook");
    expect(value(w.getByRole("combobox", { name: "Model" }))).toBe("unknown");
    expect(value(w.getByRole("combobox", { name: "Effort" }))).toBe("unknown");
    await act(async () => fireEvent.click(w.getByRole("button", { name: "Compact" })));
    expect(send).toHaveBeenLastCalledWith("p1", "/compact", expect.any(AbortSignal));
    await act(async () =>
      fireEvent.change(w.getByRole("combobox", { name: "Model" }), { target: { value: "opus" } }),
    );
    expect(send).toHaveBeenLastCalledWith("p1", "/model opus", expect.any(AbortSignal));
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

  it("the state is a pill first, in the tab marker's words and tone; a click goes to the terminal (WB-08, T-INV-19)", async () => {
    const asking = await show(SNAP, hook({ state: "asking", event: "PermissionRequest" }));
    const pill = within(asking.section).getByRole("button", {
      name: "Claude Code: Asking you (answer in the terminal)",
    });
    expect(pill).toHaveClass("claude__state--asking");
    expect(asking.section.querySelector(".claude > *")).toBe(pill);
    fireEvent.click(pill);
    expect(asking.focusTerminal).toHaveBeenCalledWith("p1");
    asking.view.unmount();
    const waiting = await show(SNAP, hook());
    expect(
      within(waiting.section).getByRole("button", { name: "Claude Code: Waiting for you" }),
    ).toHaveClass("claude__state--waiting");
    waiting.view.unmount();
    const busy = await show(SNAP, hook({ state: "busy" }));
    expect(within(busy.section).getByRole("button", { name: "Claude Code: Busy" })).toHaveClass(
      "claude__state--busy",
    );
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
    // DEC-000013 `hand_claude` (T-INV-31): a `claude` started by hand is unknown, with a short hint.
    expect(
      stateLabel(hook({ state: "unknown", event: null, sessionId: null, unhooked: true })),
    ).toBe(
      "unknown (a claude started by hand has no Kodare hooks; Restart shell in its terminal starts one with them)",
    );
  });

  it("no hook event in the time since Claude Code started: its hooks may not work (T-INV-31b)", () => {
    const start = 1_795_740_000_000;
    const silent = hook({ state: "unknown", event: null, sessionId: null, startedAt: start });
    expect(hooksSilent(silent, start + NO_HOOK_EVENT_MS - 1)).toBe(false);
    expect(stateLabel(silent, start + NO_HOOK_EVENT_MS - 1)).toBe(
      "unknown (no event from Claude Code yet)",
    );
    expect(hooksSilent(silent, start + NO_HOOK_EVENT_MS)).toBe(true);
    expect(stateLabel(silent, start + NO_HOOK_EVENT_MS)).toBe(
      "unknown (no hook event from Claude Code since it started)",
    );
    const later = start + 10 * NO_HOOK_EVENT_MS;
    // An event came, the start is not known (older backend, no Claude Code in the foreground), or the claude was
    // started by hand (its own hint): not silent.
    expect(hooksSilent({ ...silent, event: "SessionStart", state: "idle" }, later)).toBe(false);
    expect(hooksSilent({ ...silent, startedAt: null }, later)).toBe(false);
    expect(hooksSilent({ ...silent, startedAt: undefined }, later)).toBe(false);
    expect(hooksSilent({ ...silent, unhooked: true }, later)).toBe(false);
    expect(hooksSilent(null, later)).toBe(false);
    // The note names the running version and the tested one.
    expect(TESTED_CLAUDE_CODE).toBe("2.1.332");
    const other = silentHooksNote("2.1.400");
    expect(other).toContain("Claude Code 2.1.400 has sent Kodare no hook event in the 30 s");
    expect(other).toContain(
      "may not work with this version (Kodare was tested with Claude Code 2.1.332)",
    );
    expect(other).toContain("allowManagedHooksOnly");
    expect(other).toContain("folder-trust");
    expect(silentHooksNote(null)).toContain("Claude Code (version unknown) has sent");
    // Not asked yet: no "unknown" before the answer.
    expect(silentHooksNote(undefined)).toMatch(/^Claude Code has sent Kodare no hook event/);
    const tested = silentHooksNote("2.1.332");
    expect(tested).toContain("Kodare was tested with this version");
    expect(tested).not.toContain("may not work with this version");
  });

  it("shows the no-hook-event note with Claude Code's version, asked once (T-INV-31b)", async () => {
    const version = vi.fn(async () => "2.1.400");
    const silent = hook({
      state: "unknown",
      event: null,
      sessionId: null,
      startedAt: Date.now() - 2 * NO_HOOK_EVENT_MS,
    });
    const { section, view } = await show(
      SNAP,
      silent,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      version,
    );
    expect(
      within(section).getByRole("button", {
        name: "Claude Code: Unknown (no hook event from Claude Code since it started)",
      }),
    ).toBeInTheDocument();
    expect(section).toHaveTextContent("Claude Code 2.1.400 has sent Kodare no hook event");
    expect(section).toHaveTextContent("Kodare was tested with Claude Code 2.1.332");
    expect(version).toHaveBeenCalledTimes(1);
    view.unmount();
    // Just started: no note, the version is not asked.
    const fresh = vi.fn(async () => "2.1.400");
    const young = await show(
      SNAP,
      { ...silent, startedAt: Date.now() },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      fresh,
    );
    expect(young.section).toHaveTextContent("Unknown (no event from Claude Code yet)");
    expect(young.section).not.toHaveTextContent("has sent Kodare no hook event");
    expect(fresh).not.toHaveBeenCalled();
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
    // No snapshot at all (the usage hook not installed) is not another session's (WB-02).
    expect(sessionFacts(null, hook())).toEqual({ facts: null, from: "none" });
    expect(sessionFacts(null, null)).toEqual({ facts: null, from: "none" });
    // No session known from hooks: the shared snapshot, marked as the latest of any session.
    expect(sessionFacts(SNAP, null)).toEqual({ facts: SNAP, from: "latest" });
    expect(sessionFacts(SNAP, hook({ sessionId: null }))).toEqual({ facts: SNAP, from: "latest" });
  });

  it("shows the state and says when the snapshot is another session's or of any session", async () => {
    const other = await show({ ...SNAP, sessionId: "t" }, hook({ state: "busy" }));
    expect(within(other.section).getByRole("button", { name: "Claude Code: Busy" })).toBeVisible();
    expect(other.section).toHaveTextContent("another Claude Code session");
    expect(other.section).not.toHaveTextContent("Opus 5.5");
    other.view.unmount();
    const latest = await show(SNAP, null);
    // Without hook data the state row says whether Claude Code runs (WB-03); `running` is not given: it runs.
    expect(latest.section.querySelector(".claude__state")).toHaveTextContent(
      "Running, no state (started without Kodare's hooks)",
    );
    expect(latest.section).toHaveTextContent("Opus 5.5");
    expect(latest.section).toHaveTextContent("may be another project's");
    latest.view.unmount();
    const same = await show(SNAP, hook({ state: "asking" }));
    expect(same.section).toHaveTextContent("Asking you");
    expect(same.section).toHaveTextContent("Opus 5.5");
    expect(same.section).not.toHaveTextContent("another");
  });
});

describe("Claude widget states (TASK-000003: WB-02, WB-03, WB-06)", () => {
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

  it("a fresh install with hooks and no snapshot shows the install hint, not another session's", async () => {
    const { section } = await show(null, hook({ state: "idle" }));
    expect(section).not.toHaveTextContent("another Claude Code session");
    expect(section).toHaveTextContent("install the usage hook");
  });

  it("not running in the Claude terminal: says so and the controls are off with the reason", async () => {
    const { section } = await show(SNAP, null, undefined, undefined, undefined, () => false);
    expect(section.querySelector(".claude__state")).toHaveTextContent(
      "Not running in this project's Claude terminal",
    );
    const compact = within(section).getByRole("button", { name: "Compact" });
    expect(compact).toBeDisabled();
    expect(compact).toHaveAttribute(
      "title",
      "Claude Code is not running in this project's Claude terminal.",
    );
    expect(within(section).getByRole("combobox", { name: "Model" })).toBeDisabled();
  });

  it("says how old the facts are and dims old ones", async () => {
    const old = { ...SNAP, capturedAt: Date.now() - 20 * 60_000 };
    const { section } = await show(old, null);
    expect(section).toHaveTextContent("As of20 min ago (may be out of date)");
    expect(section.querySelector(".claude__facts--stale")).not.toBeNull();
  });

  it("a usage hook for a Kodare no longer there: the note says so and how to repair it (WB-05)", async () => {
    const { section } = await show(
      null,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      () => true,
    );
    expect(within(section).getByText(USAGE_HOOK_MOVED)).toBeInTheDocument();
  });

  it("ageText", () => {
    expect(ageText(0, 30_000)).toBe("just now");
    expect(ageText(0, 3 * 60_000)).toBe("3 min ago");
    expect(ageText(0, 2 * 3_600_000)).toBe("2 h ago");
    expect(ageText(0, 72 * 3_600_000)).toBe("3 days ago");
  });
});

describe("Claude widget UI (T-INV-79: WB-07, WB-09, WB-10)", () => {
  const options = (select: HTMLElement) =>
    [...select.querySelectorAll("optgroup option")].map((o) => o.textContent);

  it("the lists come from the settings, under Switch to, with the running one marked (WB-07)", async () => {
    const { section, send } = await show(
      SNAP,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { models: ["opus", "claude-sonnet-5-5", "opus[1m]"], efforts: ["low", "high"] },
    );
    const w = within(section);
    const model = w.getByRole("combobox", { name: "Model" });
    expect(model.querySelector("optgroup")).toHaveAttribute("label", "Switch to");
    expect(options(model)).toEqual(["opus (running)", "claude-sonnet-5-5", "opus[1m]"]);
    expect(options(w.getByRole("combobox", { name: "Effort" }))).toEqual(["low", "high (running)"]);
    await act(async () => fireEvent.change(model, { target: { value: "claude-sonnet-5-5" } }));
    expect(send).toHaveBeenLastCalledWith(
      "p1",
      "/model claude-sonnet-5-5",
      expect.any(AbortSignal),
    );
  });

  it("without lists of its own, today's defaults", async () => {
    const { section } = await show();
    const w = within(section);
    expect(options(w.getByRole("combobox", { name: "Model" }))).toEqual([
      "default",
      "opus (running)",
      "sonnet",
      "haiku",
      "fable",
    ]);
    expect(options(w.getByRole("combobox", { name: "Effort" }))).toEqual([
      "low",
      "medium",
      "high (running)",
      "xhigh",
      "max",
      "auto",
    ]);
  });

  it("isRunning matches an effort by name and a model by its display name's first word", () => {
    expect(isRunning("effort", "high", "high")).toBe(true);
    expect(isRunning("effort", "high", "xhigh")).toBe(false);
    expect(isRunning("model", "opus", "Opus 5.5")).toBe(true);
    expect(isRunning("model", "opus", "Opus 5.5 (1M context)")).toBe(true);
    expect(isRunning("model", "claude-opus-5-5", "claude-opus-5-5")).toBe(true);
    expect(isRunning("model", "sonnet", "Opus 5.5")).toBe(false);
    expect(isRunning("model", "default", "Default")).toBe(true);
    expect(isRunning("model", "default", "default (Opus 5.5)")).toBe(false);
    expect(isRunning("model", "opus", null)).toBe(false);
  });

  it("context is a meter with Compact beside it; the warning tone from 80 % (WB-09)", async () => {
    const low = await show();
    const meter = within(low.section).getByRole("meter", { name: "Context used" });
    expect(meter).toHaveAttribute("aria-valuenow", "42");
    expect(meter).not.toHaveClass("claude__meter--high");
    expect(meter.closest("dd")).toContainElement(
      within(low.section).getByRole("button", { name: "Compact" }),
    );
    low.view.unmount();
    const high = await show({ ...SNAP, contextUsed: 86.2 });
    expect(within(high.section).getByRole("meter", { name: "Context used" })).toHaveClass(
      "claude__meter--high",
    );
    expect(high.section).toHaveTextContent("86% used");
    high.view.unmount();
    // Unknown context: no meter; Compact is still there.
    const none = await show(null);
    expect(within(none.section).queryByRole("meter")).toBeNull();
    expect(none.section).toHaveTextContent("Contextunknown");
    expect(within(none.section).getByRole("button", { name: "Compact" })).toBeEnabled();
  });

  it("a waiting send says so and can be cancelled; the focus goes to Cancel and back (WB-10)", async () => {
    const send = vi.fn(
      (_p: string, _line: string, signal?: AbortSignal) =>
        new Promise<undefined>((_resolve, reject) =>
          signal?.addEventListener("abort", () =>
            reject(new Error("Cancelled; nothing was typed")),
          ),
        ),
    );
    const { section } = await show(SNAP, null, send);
    const w = within(section);
    const compact = w.getByRole("button", { name: "Compact" });
    compact.focus();
    await act(async () => fireEvent.click(compact));
    expect(w.getByRole("status")).toHaveTextContent("Waiting for Claude Code to be idle…");
    const cancel = w.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    expect(compact).toBeDisabled();
    await act(async () => fireEvent.click(cancel));
    expect(w.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(w.getByRole("status")).toHaveTextContent("Cancelled; nothing was typed.");
    expect(w.queryByRole("alert")).toBeNull();
    expect(compact).toBeEnabled();
    expect(compact).toHaveFocus();
  });

  it("a success note goes after a few seconds; a refusal stays (WB-10)", async () => {
    const { section, send } = await show();
    const w = within(section);
    vi.useFakeTimers();
    try {
      await act(async () => fireEvent.click(w.getByRole("button", { name: "Compact" })));
      expect(w.getByRole("status")).toHaveTextContent("Typed /compact");
      await act(async () => void vi.advanceTimersByTime(NOTE_SHOWN_MS + 10));
      expect(w.queryByRole("status")).toBeNull();
      send.mockRejectedValueOnce(new Error("Claude Code is busy; nothing was typed"));
      await act(async () => fireEvent.click(w.getByRole("button", { name: "Compact" })));
      await act(async () => void vi.advanceTimersByTime(NOTE_SHOWN_MS * 3));
      expect(w.getByRole("alert")).toHaveTextContent("busy");
    } finally {
      vi.useRealTimers();
    }
  });
});
