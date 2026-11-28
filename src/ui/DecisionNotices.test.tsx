// T-M7-05 — the decision notices as shown (D-161 (b), D-165): what a new decision's notice says (blocking, the project
// when it is not the active one, the title with hidden characters made visible), Open / dismiss, and the auto-mode
// countdown with Pause, where any pointer, key or focus on the notice pauses.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type {
  DecisionNotice,
  DecisionNoticesState,
  DecisionNoticesStore,
} from "../state/decisionNotices";
import { DecisionNotices } from "./DecisionNotices";

const notice = (over: Partial<DecisionNotice> = {}): DecisionNotice => ({
  key: "p1\nDEC-000012",
  projectId: "p1",
  decisionId: "DEC-000012",
  title: "Storage format for exported reports",
  blocking: false,
  auto: null,
  ...over,
});

function show(items: DecisionNotice[], activeId: string | null = "p1") {
  const actions = { interact: vi.fn(), open: vi.fn(), dismiss: vi.fn(), dispose: vi.fn() };
  const store: DecisionNoticesStore = createStore<DecisionNoticesState>()(() => ({
    items,
    ...actions,
  }));
  const names: Record<string, string> = { p1: "my-project", p2: "web‮shop" };
  render(
    <DecisionNotices notices={store} activeId={activeId} projectName={(id) => names[id] ?? null} />,
  );
  return { store, ...actions };
}

describe("DecisionNotices", () => {
  it("a new decision of the active project: id, title, Open; no project name", () => {
    const s = show([notice()]);
    const card = screen.getByRole("group", { name: "DEC-000012" });
    expect(card.textContent).toContain("DEC-000012 needs your decision");
    expect(card.textContent).toContain("Storage format for exported reports");
    expect(card.textContent).not.toContain("my-project");
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(s.open).toHaveBeenCalledWith("p1\nDEC-000012");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss the notice about DEC-000012" }));
    expect(s.dismiss).toHaveBeenCalledWith("p1\nDEC-000012");
  });

  it("a blocking decision of a background project says so and names the project (hidden characters visible)", () => {
    show([
      notice({
        key: "p2\nDEC-000004",
        projectId: "p2",
        decisionId: "DEC-000004",
        blocking: true,
        title: "a​b",
      }),
    ]);
    const card = screen.getByRole("group", { name: "DEC-000004 in web�shop" });
    expect(card.className).toContain("notice--blocking");
    expect(card.textContent).toContain(
      "Blocking: DEC-000004 in web�shop needs your decision before Claude Code can go on",
    );
    expect(card.textContent).toContain("a�b");
  });

  it("the auto-mode countdown: seconds left and Pause; any interaction with the notice pauses", () => {
    const s = show([notice({ auto: { kind: "running", secondsLeft: 8 } })]);
    expect(screen.getByRole("timer").textContent).toBe("Claude Code will answer DEC-000012 in 8 s");
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(s.interact).toHaveBeenCalled();
    s.interact.mockClear();
    const card = screen.getByRole("group", { name: "DEC-000012" });
    fireEvent.pointerDown(card);
    expect(s.interact).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(card, { key: "a" });
    expect(s.interact).toHaveBeenCalledTimes(2);
    fireEvent.focus(screen.getByRole("button", { name: "Open" }));
    expect(s.interact).toHaveBeenCalledTimes(3);
  });

  it("paused and refused countdowns say what happens now", () => {
    const s = show([notice({ auto: { kind: "paused" } })]);
    expect(screen.getByText(/Paused — Claude Code will not answer it/)).toBeTruthy();
    act(() =>
      s.store.setState({
        items: [notice({ auto: { kind: "stopped", message: "The decision changed" } })],
      }),
    );
    expect(
      screen.getByText(
        "Not answered automatically: The decision changed. Its proposal stays a suggestion.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });
});
