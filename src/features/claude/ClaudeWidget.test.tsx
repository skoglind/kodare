import { act, fireEvent, render, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { UsageSnapshot } from "../../ipc/types";
import { createListeners } from "../../state/listeners";
import { createSource } from "../../state/sources";
import { testServices } from "../../test/appServices";
import { claudeStatus } from "../../test/fixtures";
import { panel, settingsShowing } from "../../test/workspacePanel";
import { claudeWidget, sessionFacts } from "./ClaudeWidget";

const SNAP: UsageSnapshot = {
  capturedAt: 1,
  sessionId: "s",
  fiveHour: null,
  sevenDay: null,
  model: "Opus 5.5",
  effort: "high",
  contextUsed: 41.6,
};

it("while a send waits for the safe-send rules, nothing else is sent", async () => {
  let done: () => void = () => {};
  const send = vi.fn(
    (_p: string, _line: string) => new Promise<undefined>((r) => (done = () => r(undefined))),
  );
  const usage = createSource({ fetch: async () => ({ snapshot: SNAP }), interval: null });
  const { container } = render(
    panel({
      widgets: [
        claudeWidget({
          usageOf: () => usage,
          send,
          subscribe: createListeners<string>().add,
          hookStatus: () => null,
          focusTerminal: vi.fn(),
          idlePause: testServices().idlePause,
        }),
      ],
      settings: settingsShowing("claude"),
      openView: vi.fn(),
    }),
  );
  await act(async () => undefined);
  const w = within(container.querySelector<HTMLElement>("section")!);
  fireEvent.click(w.getByRole("combobox", { name: "Model" }));
  await act(async () => fireEvent.click(w.getByRole("option", { name: /^haiku/ })));
  const compact = () => fireEvent.click(w.getByRole("button", { name: "Compact" }));
  compact();
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => done());
  compact();
  expect(send).toHaveBeenLastCalledWith("p1", "/compact", expect.any(AbortSignal));
});

it("shows only this session's model and context: the shared snapshot only when it is the same session's", () => {
  const own = { ...SNAP, sessionId: "s", model: "Haiku 5.5" };
  const other = { ...SNAP, sessionId: "t" };
  const facts = (snap: UsageSnapshot | null, hook: Parameters<typeof claudeStatus>[0]) =>
    sessionFacts(snap, claudeStatus(hook));
  expect(facts(other, { usage: own })).toEqual({ facts: own, from: "session" });
  expect(facts(SNAP, {})).toEqual({ facts: SNAP, from: "session" });
  expect(facts(other, {})).toEqual({ facts: null, from: "other" });
  expect(facts(other, { usage: { ...own, sessionId: "old" } })).toEqual({
    facts: null,
    from: "other",
  });
  expect(sessionFacts(SNAP, null)).toEqual({ facts: SNAP, from: "latest" });
});
