// T-M7-04 — auto mode in the decision view (D-165, §7.3): the countdown banner with Pause, the pause on any
// interaction with the decision (not on the view's own first focus), the paused proposal as a pre-selected suggestion,
// a pause remembered after a reload, and a refused commit explained.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autoSetup, SHA, withProposal } from "../../../test/decisionAutoFixtures";
import { DecisionView } from "./DecisionView";
import { createDecisionDrafts } from "./drafts";

function showAuto(...args: Parameters<typeof autoSetup>) {
  const s = autoSetup(...args);
  const drafts = createDecisionDrafts({ answer: vi.fn() });
  render(
    <DecisionView
      projectId="p1"
      decisionId="DEC-000012"
      decisions={s.store}
      answering={{ drafts, auto: s.auto }}
    />,
  );
  return s;
}

/** Lets the stores' promises and the view's effects run (fake timers). */
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("auto mode in the decision view", () => {
  it("shows the countdown with Pause; Pause stops it for good and the proposal stays pre-selected", async () => {
    const { auto, services } = showAuto();
    await settle();
    const timer = screen.getByRole("timer");
    expect(timer).toHaveTextContent("Claude Code will answer in 10 s");
    // The view's own first focus is not an interaction.
    expect(services.pause).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.getByRole("timer")).toHaveTextContent("Claude Code will answer in 7 s");
    fireEvent.click(within(screen.getByRole("timer")).getByRole("button", { name: "Pause" }));
    expect(screen.queryByRole("timer")).toBeNull();
    expect(
      screen.getByText("Paused — Claude Code will not answer this decision"),
    ).toBeInTheDocument();
    expect(screen.getByText(/pre-selected in the questions below/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /JSON/ })).toHaveAttribute("aria-checked", "true");
    expect(services.pause).toHaveBeenCalledWith("p1", "DEC-000012", SHA);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(services.commit).not.toHaveBeenCalled();
    auto.getState().dispose();
  });

  it.each([
    ["a key", (el: Element) => fireEvent.keyDown(el, { key: "ArrowDown" })],
    ["a click", (el: Element) => fireEvent.pointerDown(el)],
    ["focus", (el: Element) => fireEvent.focus(el)],
  ])("%s in the decision pauses the countdown", async (_name, interact) => {
    const { auto, services } = showAuto();
    await settle();
    expect(screen.getByRole("timer")).toBeInTheDocument();
    interact(screen.getByRole("radio", { name: "CSV" }));
    expect(screen.queryByRole("timer")).toBeNull();
    expect(services.pause).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(services.commit).not.toHaveBeenCalled();
    auto.getState().dispose();
  });

  it("a pause kept by the backend shows as paused after a reload", async () => {
    const { auto, services } = showAuto(withProposal(), {
      paused: [{ decisionId: "DEC-000012", proposalSha256: SHA, pausedAt: "2026-11-28T15:01:00Z" }],
    });
    await settle();
    expect(screen.queryByRole("timer")).toBeNull();
    expect(
      screen.getByText("Paused — Claude Code will not answer this decision"),
    ).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(services.commit).not.toHaveBeenCalled();
    auto.getState().dispose();
  });

  it("says why a commit was refused; the proposal stays a suggestion", async () => {
    const { auto } = showAuto(withProposal(), {
      commit: async () => ({
        kind: "notEligible",
        reason: "editedAfterSeen",
        message: "DEC-000012 was changed after Kodare first showed it",
      }),
    });
    await settle();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(
      screen.getByText("Claude Code's proposal was not saved automatically"),
    ).toBeInTheDocument();
    expect(screen.getByText(/was changed after Kodare first showed it\./)).toBeInTheDocument();
    auto.getState().dispose();
  });

  it("at level Off the proposal is only a suggestion", async () => {
    const { auto } = showAuto(withProposal(), { level: "off" });
    await settle();
    expect(screen.queryByRole("timer")).toBeNull();
    expect(screen.getByText("Claude Code proposes an answer")).toBeInTheDocument();
    auto.getState().dispose();
  });
});
