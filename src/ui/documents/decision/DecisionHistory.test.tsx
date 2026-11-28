// T-M7-03 — the decision history (D-164): filter open / answered / all, sort by date, free-text search over titles
// and each decision's full text (questions, answers, comments, notes), empty states, opening a decision, keyboard.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { isViewId, DECISION_HISTORY_VIEW } from "../../../state/documents";
import {
  decisionFile,
  detailOf,
  entryOf,
  storeWith,
  version,
} from "../../../test/decisionFixtures";
import { DecisionHistory } from "./DecisionHistory";

const pending = detailOf({ lastEventAt: "2026-11-28T14:05:00+01:00" });
const answered = detailOf({
  id: "DEC-000013",
  title: "Wording of the empty-state message",
  decision: decisionFile({
    id: "DEC-000013",
    title: "Wording of the empty-state message",
    priority: "normal",
    blocking: [],
  }),
  priority: "normal",
  blockedTasks: [],
  status: "answered",
  activeVersion: 2,
  answers: [version(1, "replaced"), version(2, "active")],
  provenance: [
    { version: 1, provenance: "external", recordedAt: null },
    { version: 2, provenance: "kodare", recordedAt: null },
  ],
  lastEventAt: "2026-11-29T09:02:10+01:00",
});
const withdrawn = detailOf({
  id: "DEC-000010",
  title: "Old logging question",
  decision: decisionFile({ id: "DEC-000010", title: "Old logging question" }),
  status: "withdrawn",
  was: "pending",
  lastEventAt: "2026-11-27T08:00:00Z",
});
const invalid = detailOf({
  id: "DEC-000011",
  title: null,
  decision: null,
  status: "invalid",
  lastEventAt: "2026-11-26T08:00:00Z",
});
const all = [pending, answered, withdrawn, invalid];

const rowTitles = () =>
  within(screen.getByRole("list", { name: "Decisions" }))
    .getAllByRole("button")
    .map((b) => b.querySelector(".decision-row__title")!.textContent);

describe("DecisionHistory", () => {
  it("is a view tab of its own", () => {
    expect(isViewId(DECISION_HISTORY_VIEW)).toBe(true);
  });

  it("lists every decision newest first with status, provenance and counts; filters and sorts", async () => {
    const openDecision = vi.fn();
    const { store } = storeWith(all);
    render(<DecisionHistory projectId="p1" decisions={store} openDecision={openDecision} />);
    await screen.findByRole("list", { name: "Decisions" });
    expect(screen.getByText("1 waiting for you")).toBeInTheDocument();
    expect(screen.getByText("1 blocking work")).toBeInTheDocument();
    expect(screen.getByText("1 closed")).toBeInTheDocument();
    expect(rowTitles()).toEqual([
      "DEC-000013 Wording of the empty-state message",
      "DEC-000012 Storage format for exported reports",
      "DEC-000010 Old logging question",
      "DEC-000011 (title not readable)",
    ]);
    const rows = within(screen.getByRole("list", { name: "Decisions" })).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("Answered");
    expect(rows[0]).toHaveTextContent("2 answer versions");
    expect(rows[0]).toHaveTextContent("Answered in Kodare");
    expect(rows[1]).toHaveTextContent("Waiting for you");
    expect(rows[1]).toHaveTextContent("Blocking work");
    expect(rows[2]).toHaveTextContent("Withdrawn by Claude · was still open");
    expect(rows[3]).toHaveTextContent("Invalid file");

    fireEvent.click(screen.getByRole("radio", { name: /^Open/ }));
    expect(rowTitles()).toEqual(["DEC-000012 Storage format for exported reports"]);
    fireEvent.click(screen.getByRole("radio", { name: /^Answered/ }));
    expect(rowTitles()).toEqual(["DEC-000013 Wording of the empty-state message"]);
    expect(screen.getByRole("radio", { name: /^Answered/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("radio", { name: /^All/ }));
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), {
      target: { value: "oldest" },
    });
    expect(rowTitles()[0]).toBe("DEC-000011 (title not readable)");

    fireEvent.click(
      within(screen.getByRole("list", { name: "Decisions" })).getAllByRole("button")[0]!,
    );
    expect(openDecision).toHaveBeenCalledWith("DEC-000011");
  });

  it("searches titles at once and the full text (answers, comments, notes) as it loads", async () => {
    const { store, show } = storeWith(all);
    render(<DecisionHistory projectId="p1" decisions={store} openDecision={vi.fn()} />);
    await screen.findByRole("list", { name: "Decisions" });
    expect(show).not.toHaveBeenCalled(); // nothing loaded until a search is typed
    const search = screen.getByRole("searchbox", { name: "Search decisions" });
    fireEvent.change(search, { target: { value: "logging" } });
    expect(rowTitles()).toEqual(["DEC-000010 Old logging question"]);
    // A correction's note and an answer's comment are found once the full texts are loaded.
    fireEvent.change(search, { target: { value: "nested totals" } });
    await waitFor(() =>
      expect(rowTitles()).toEqual(["DEC-000013 Wording of the empty-state message"]),
    );
    expect(show).toHaveBeenCalledTimes(4);
    fireEvent.change(search, { target: { value: "no such words" } });
    expect(await screen.findByText("No decisions match “no such words”.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(rowTitles()).toHaveLength(4);
    // Escape clears the search too.
    fireEvent.change(search, { target: { value: "logging" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
  });

  it("moves between rows with the arrow keys and opens with Enter", async () => {
    const openDecision = vi.fn();
    const { store } = storeWith(all);
    render(<DecisionHistory projectId="p1" decisions={store} openDecision={openDecision} />);
    const list = await screen.findByRole("list", { name: "Decisions" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search decisions" }), {
      key: "ArrowDown",
    });
    expect(document.activeElement).toBe(rows[0]);
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1]!, { key: "End" });
    expect(document.activeElement).toBe(rows[3]);
    fireEvent.keyDown(rows[3]!, { key: "Home" });
    expect(document.activeElement).toBe(rows[0]);
    fireEvent.keyDown(rows[0]!, { key: "ArrowUp" }); // stays at the top
    expect(document.activeElement).toBe(rows[0]);
    fireEvent.click(rows[0]!); // Enter on a button clicks it
    expect(openDecision).toHaveBeenCalledWith("DEC-000013");
  });

  it("says when there is nothing to show", async () => {
    const { store } = storeWith([], []);
    render(<DecisionHistory projectId="p1" decisions={store} />);
    expect(
      await screen.findByText(
        "No decisions in this project yet. Claude Code creates one when it needs your answer.",
      ),
    ).toBeInTheDocument();

    const only = storeWith([answered]);
    const r = render(<DecisionHistory projectId="p1" decisions={only.store} />);
    await within(r.container).findByRole("list", { name: "Decisions" });
    fireEvent.click(within(r.container).getByRole("radio", { name: /^Open/ }));
    expect(
      within(r.container).getByText("Nothing is waiting for you: no open decisions."),
    ).toBeInTheDocument();
    fireEvent.click(within(r.container).getByRole("button", { name: "Show all decisions" }));
    expect(within(r.container).getAllByRole("listitem")).toHaveLength(1);
  });

  it("explains a missing decisions/ folder and offers to create it", async () => {
    const initialize = vi.fn();
    const { store } = storeWith([], [], { reason: "noFolder", detail: null });
    render(<DecisionHistory projectId="p1" decisions={store} initialize={initialize} />);
    expect(
      await screen.findByText("The project's AI workspace has no decisions/ folder yet."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Initialize structure" }));
    expect(initialize).toHaveBeenCalled();
  });

  it("marks an external answer in the row", async () => {
    const ext = {
      ...answered,
      provenance: [{ version: 2, provenance: "external" as const, recordedAt: null }],
    };
    const { store } = storeWith([ext], [entryOf(ext)]);
    render(<DecisionHistory projectId="p1" decisions={store} />);
    expect(await screen.findByText("External answer")).toBeInTheDocument();
  });
});
