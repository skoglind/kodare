import { expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type { DecisionEntry } from "../../ipc/types";
import { detailOf, entryOf, storeWith, summaryOf } from "../../test/decisionFixtures";
import { createWayBack } from "../../state/wayBack";
import { createNextDecision } from "./nextDecision";

const entry = (id: string, over: Partial<DecisionEntry> = {}): DecisionEntry => ({
  ...entryOf(detailOf({ id, title: `Title ${id}` })),
  priority: "normal",
  ...over,
});

interface Model {
  projects: { id: string; name: string }[];
  activeId: string | null;
  activate(id: string): void;
}

function setup(open: Record<string, DecisionEntry[]>) {
  const { store: decisions } = storeWith([detailOf()]);
  const put = (byProject: Record<string, DecisionEntry[]>) =>
    decisions.setState({
      byProject: Object.fromEntries(
        Object.entries(byProject).map(([id, entries]) => [
          id,
          { kind: "ready" as const, summary: summaryOf(entries), refreshing: false, error: null },
        ]),
      ) as never,
    });
  put(open);
  const projects = createStore<Model>((set) => ({
    projects: [
      { id: "a", name: "alpha" },
      { id: "b", name: "beta" },
      { id: "c", name: "gamma" },
    ],
    activeId: "a",
    activate: (id) => set({ activeId: id }),
  }));
  const show = vi.fn((id: string, _decision: string) => projects.getState().activate(id));
  const notify = vi.fn();
  const shown = vi.fn((_id: string): string | null => null);
  const wayBack = createWayBack(projects, vi.fn());
  const next = createNextDecision({ decisions, projects, wayBack, shown, show, notify });
  return { put, shown, show, notify, next };
}

it("the next open decision is this project's own first, then the most urgent of the others, which is named", () => {
  const { next, show, notify, put } = setup({
    a: [entry("DEC-000001")],
    b: [entry("DEC-000002", { createdAt: "2026-01-01T00:00:00Z" })],
    c: [
      entry("DEC-000003", { priority: "blocking" }),
      entry("DEC-000004", { status: "answered" }),
      entry("DEC-000005"),
    ],
  });
  next.next("a");
  expect(show).toHaveBeenLastCalledWith("a", "DEC-000001");
  expect(notify).not.toHaveBeenCalled();
  put({ a: [], b: [entry("DEC-000002")], c: [entry("DEC-000003", { priority: "blocking" })] });
  next.next("a");
  expect(show).toHaveBeenLastCalledWith("c", "DEC-000003");
  expect(notify).toHaveBeenLastCalledWith(
    "No open decision left in alpha. The next one is in gamma.",
    "info",
  );
  put({ a: [], b: [], c: [] });
  show.mockClear();
  next.next("c");
  expect(show).not.toHaveBeenCalled();
});

it("from the decision shown the next is the one after it, round to the first", () => {
  const { next, show, shown, put } = setup({
    a: [entry("DEC-000001"), entry("DEC-000002"), entry("DEC-000003", { priority: "blocking" })],
    b: [entry("DEC-000004")],
  });
  show.mockImplementation((_id, decision) => void shown.mockReturnValue(decision));
  for (const id of ["DEC-000003", "DEC-000001", "DEC-000002", "DEC-000003"]) {
    next.next("a");
    expect(show).toHaveBeenLastCalledWith("a", id);
  }
  put({ a: [entry("DEC-000003")], b: [entry("DEC-000004")] });
  next.next("a");
  expect(show).toHaveBeenLastCalledWith("b", "DEC-000004");
  put({ a: [entry("DEC-000004")] });
  show.mockClear();
  next.next("a");
  expect(show).not.toHaveBeenCalled();
});
