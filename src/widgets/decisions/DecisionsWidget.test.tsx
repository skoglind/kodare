// T-M7-02 — the Decisions widget (AC-M7-01, -02, -09 list part, -12 widget part) and the pending badges (D-161).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DecisionEntry,
  DecisionsSummary,
  DecisionsUpdate,
  EffectiveSettings,
} from "../../ipc/types";
import { createStore } from "zustand/vanilla";
import type { DecisionAutoStore } from "../../state/decisionAuto";
import { createDecisionsStore, type DecisionsStore } from "../../state/decisions";
import { settingsTabRequest } from "../../ui/settings/fieldDrafts";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { ProjectTabs } from "../../ui/ProjectTabs";
import type { OpenProject } from "../../state/projects";
import { WorkspacePanel } from "../WorkspacePanel";
import { WidgetFrame } from "../WidgetFrame";
import { DecisionBadge, pendingText } from "./DecisionBadge";
import {
  decisionsTab,
  decisionsWidget,
  HISTORY_SHOWN,
  recentStatus,
  type AutoCountdown,
  type DecisionsWidgetServices,
} from "./DecisionsWidget";
import { returnToWidget } from "./focusReturn";
import { clearSelection, mouseClick, selectText } from "../../test/selection";

const NOW = Date.parse("2026-11-28T12:00:00Z");

afterEach(() => vi.useRealTimers());

const entry = (over: Partial<DecisionEntry>): DecisionEntry => ({
  id: "DEC-000001",
  status: "pending",
  was: null,
  sha256: "a",
  title: "Pick a database",
  category: "persistence",
  priority: "normal",
  createdAt: "2026-11-28T09:00:00Z",
  requiresHuman: false,
  blockedTasks: [],
  unansweredRequired: 1,
  activeVersion: null,
  versions: 0,
  answeredBy: null,
  provenance: null,
  proposal: null,
  editedAfterSeen: false,
  firstSeen: null,
  lastEventAt: null,
  reasons: [],
  warnings: 0,
  recordedAnswersLost: 0,
  used: false,
  archived: false,
  ...over,
});

function summary(entries: DecisionEntry[], over: Partial<DecisionsSummary> = {}): DecisionsSummary {
  const n = (s: DecisionEntry["status"]) => entries.filter((e) => e.status === s).length;
  return {
    revision: 1,
    unavailable: null,
    counts: {
      pending: n("pending"),
      blocking: entries.filter((e) => e.status === "pending" && e.priority === "blocking").length,
      answered: n("answered"),
      superseded: n("superseded"),
      withdrawn: n("withdrawn"),
      invalid: n("invalid"),
      incomplete: 0,
      archived: 0,
    },
    entries,
    ...over,
  };
}

/** A store whose project "p1" lists `first`; `push` sends a newer summary over the channel. */
async function storeWith(first: DecisionsSummary, listenFails = false) {
  let onUpdate: ((u: DecisionsUpdate) => void) | null = null;
  const decisions = createDecisionsStore({
    listen: async (cb) => {
      if (listenFails) throw new Error("channel closed");
      onUpdate = cb;
    },
    list: async () => first,
    show: () => new Promise(() => undefined),
    now: () => NOW,
  });
  decisions.getState().track("p1");
  await act(async () => {
    await decisions.getState().start();
  });
  let revision = first.revision;
  const push = (s: DecisionsSummary) =>
    act(() => onUpdate?.({ id: "p1", summary: { ...s, revision: ++revision } }));
  return { decisions, push };
}

async function show(
  first: DecisionsSummary,
  extra: Partial<DecisionsWidgetServices> = {},
  listenFails = false,
) {
  vi.setSystemTime(NOW);
  const { decisions, push } = await storeWith(first, listenFails);
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "decisions", visible: true }] },
    } as unknown as EffectiveSettings,
  });
  const openView = vi.fn();
  render(
    <WorkspacePanel
      projectId="p1"
      services={{
        widgets: [decisionsWidget({ decisions, projectName: () => "my-project", ...extra })],
        settings,
        openFile: vi.fn(),
        openView,
        decisions,
      }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return {
    decisions,
    push,
    openView,
    section: screen.getByRole("region", { name: /Decisions/ }),
  };
}

const header = (section: HTMLElement) => section.querySelector<HTMLElement>(".widget__title")!;

const rowsOf = (section: HTMLElement) =>
  Array.from(section.querySelectorAll<HTMLButtonElement>("[data-decision-row]"));

describe("Decisions widget", () => {
  it("lists pending decisions with every AC-M7-01 field, blocking first and highlighted", async () => {
    const { section } = await show(
      summary([
        entry({
          id: "DEC-000002",
          title: "Drop the old API?",
          priority: "blocking",
          category: "interface",
          unansweredRequired: 2,
          blockedTasks: ["T-1", "T-2", "T-3", "T-4"],
          createdAt: "2026-11-28T10:00:00Z",
        }),
        entry({ id: "DEC-000001" }),
      ]),
    );
    // The header count is the pending count.
    expect(header(section).textContent).toContain("2");
    expect(section.textContent).toContain("2 decisions waiting for you, 1 blocking");
    const rows = rowsOf(section);
    expect(rows.map((r) => r.dataset.decisionRow)).toEqual(["DEC-000002", "DEC-000001"]);
    expect(rows[0]!.className).toContain("decisions__row--blocking");
    expect(rows[1]!.className).toContain("decisions__row--pending");
    const first = rows[0]!;
    expect(first.textContent).toContain("Drop the old API?");
    expect(first.textContent).toContain("Blocking");
    expect(first.textContent).toContain("Interface");
    expect(first.textContent).toContain("2 questions to answer");
    expect(first.textContent).toContain("blocks T-1, T-2, T-3 +1");
    expect(within(first).getByText("2 h ago").title).toMatch(/^Created /);
    expect(rows[1]!.textContent).toContain("Persistence");
    expect(rows[1]!.textContent).toContain("1 question to answer");
    expect(rows[1]!.textContent).not.toContain("Blocking");
  });

  it("opens a decision's tab on click (Enter on the focused row is the button's click)", async () => {
    const { section, openView } = await show(summary([entry({})]));
    const row = rowsOf(section)[0]!;
    expect(row.tagName).toBe("BUTTON");
    fireEvent.click(row);
    expect(openView).toHaveBeenCalledWith("p1", "decision:DEC-000001");
  });

  it("a row's text can be selected: a drag-selection in it does not open the decision (T-INV-13, WB-37)", async () => {
    const { section, openView } = await show(summary([entry({})]));
    const row = rowsOf(section)[0]!;
    expect(row).toHaveAttribute("data-selectable-row");
    expect(row.closest(".selectable")).not.toBeNull();
    selectText(row);
    mouseClick(row);
    expect(openView).not.toHaveBeenCalled();
    clearSelection();
    mouseClick(row);
    expect(openView).toHaveBeenCalledWith("p1", "decision:DEC-000001");
  });

  it("is one tab stop with roving focus: Up/Down, Home/End over pending and recent rows", async () => {
    const { section } = await show(
      summary([
        entry({ id: "DEC-000003", priority: "blocking" }),
        entry({ id: "DEC-000001" }),
        entry({ id: "DEC-000002", status: "answered", activeVersion: 1, versions: 1 }),
      ]),
    );
    const rows = rowsOf(section);
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    rows[0]!.focus();
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    expect(rowsOf(section).map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    fireEvent.keyDown(rows[1]!, { key: "End" });
    expect(document.activeElement).toBe(rows[2]);
    fireEvent.keyDown(rows[2]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[2]);
    fireEvent.keyDown(rows[2]!, { key: "Home" });
    expect(document.activeElement).toBe(rows[0]);
    fireEvent.keyDown(rows[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(rows[0]);
  });

  it("returns focus to the row a decision was opened from (the view's Esc)", async () => {
    const { section } = await show(
      summary([entry({ id: "DEC-000001" }), entry({ id: "DEC-000002" })]),
    );
    const rows = rowsOf(section);
    fireEvent.click(rows[1]!);
    (document.activeElement as HTMLElement | null)?.blur();
    let back = false;
    act(() => {
      back = returnToWidget("p1", "DEC-000002");
    });
    expect(back).toBe(true);
    expect(document.activeElement).toBe(rows[1]);
    expect(returnToWidget("p1", "DEC-000009")).toBe(false);
    expect(returnToWidget("p2", "DEC-000001")).toBe(false);
  });

  it("with nothing pending shows no count, no alert and one quiet line, plus recent decisions", async () => {
    const { section } = await show(
      summary([
        entry({
          id: "DEC-000004",
          status: "answered",
          answeredBy: "claude_auto",
          activeVersion: 1,
        }),
        entry({ id: "DEC-000003", status: "answered", activeVersion: 2, versions: 2 }),
        entry({ id: "DEC-000002", status: "withdrawn", was: "pending" }),
        entry({ id: "DEC-000001", status: "superseded", was: "pending" }),
        entry({ id: "DEC-000000", status: "answered", activeVersion: 1 }),
      ]),
    );
    expect(header(section).textContent).toBe("▾Decisions");
    expect(within(section).queryByRole("alert")).toBeNull();
    expect(screen.queryByTestId("decision-badge")).toBeNull();
    expect(section.textContent).toContain("No open decisions in my-project.");
    // At most four recent ones, newest first, each in plain words.
    const rows = rowsOf(section);
    expect(rows.map((r) => r.textContent)).toEqual([
      "Pick a databaseAnswered by Claude",
      "Pick a databaseCorrected",
      "Pick a databaseWithdrawn",
      "Pick a databaseSuperseded",
    ]);
  });

  it("says where decisions come from when there are none at all", async () => {
    const { section } = await show(summary([]));
    expect(section.textContent).toContain(
      "No open decisions in my-project. When Claude Code needs your answer, it asks here.",
    );
    expect(rowsOf(section)).toHaveLength(0);
  });

  it("counts invalid decision files on a line of their own", async () => {
    const { section } = await show(
      summary([
        entry({ id: "DEC-000005", status: "invalid", title: null, reasons: ["decision_file"] }),
      ]),
    );
    expect(section.textContent).toContain(
      "1 invalid decision file — open one to see what is wrong",
    );
    expect(rowsOf(section)[0]!.textContent).toBe("DEC-000005Invalid file");
  });

  it("warns when answers saved in Kodare are missing or changed, and opens the decision (T-M6-08)", async () => {
    const { section, openView } = await show(
      summary([
        entry({ id: "DEC-000001" }),
        entry({ id: "DEC-000002", status: "answered", recordedAnswersLost: 2 }),
        entry({ id: "DEC-000003", status: "answered", recordedAnswersLost: 1 }),
      ]),
    );
    const note = within(section).getByRole("note");
    expect(note.textContent).toBe(
      "3 answers saved in Kodare are missing or changed in decisions/ — open the decision to see which: DEC-000002, DEC-000003",
    );
    fireEvent.click(within(note).getByRole("button", { name: "DEC-000003" }));
    expect(openView).toHaveBeenCalledWith("p1", "decision:DEC-000003");
  });

  it("has no lost-answers line when none are lost", async () => {
    const { section } = await show(summary([entry({})]));
    expect(within(section).queryByRole("note")).toBeNull();
  });

  it("offers History and the Inbox window when they exist", async () => {
    const openHistory = vi.fn();
    const openInbox = vi.fn();
    const { section } = await show(
      summary([entry({}), entry({ id: "DEC-000002", status: "answered", activeVersion: 1 })]),
      { openHistory, openInbox },
    );
    fireEvent.click(within(section).getByRole("button", { name: "History (1)" }));
    expect(openHistory).toHaveBeenCalledWith("p1");
    fireEvent.click(within(section).getByRole("button", { name: "Open Inbox window" }));
    expect(openInbox).toHaveBeenCalledWith("p1");
  });

  it("shows Claude's open proposal, and the countdown while one runs", async () => {
    let left: number | null = null;
    const listeners = new Set<() => void>();
    const countdown: AutoCountdown = {
      subscribe: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      secondsLeft: (p, id) => (p === "p1" && id === "DEC-000001" ? left : null),
      pause: vi.fn(),
    };
    const { section } = await show(summary([entry({ proposal: "open" })]), { countdown });
    expect(section.textContent).toContain("Claude has proposed an answer");
    left = 7.2;
    act(() => listeners.forEach((l) => l()));
    expect(within(section).getByRole("timer").textContent).toBe(
      "Claude will answer in 8 s — Pause or open it to stop",
    );
    // Pause beside the row (T-INV-48, WB-27): the countdown stops without opening the decision.
    fireEvent.click(
      within(section).getByRole("button", {
        name: "Pause: Claude Code will not answer DEC-000001",
      }),
    );
    expect(countdown.pause).toHaveBeenCalledWith("p1", "DEC-000001");
    vi.mocked(countdown.pause!).mockClear();
    // Opening it is the user stepping in (T-M7-04, D-165): the countdown stops.
    fireEvent.click(rowsOf(section)[0]!);
    expect(countdown.pause).toHaveBeenCalledWith("p1", "DEC-000001");
    // No countdown, no Pause.
    left = null;
    act(() => listeners.forEach((l) => l()));
    expect(within(section).queryByRole("button", { name: /^Pause/ })).toBeNull();
  });

  it("names each row's ID and when a Recent one was answered (T-INV-48, WB-27)", async () => {
    const { section } = await show(
      summary([
        entry({}),
        entry({
          id: "DEC-000002",
          status: "answered",
          activeVersion: 1,
          lastEventAt: "2026-11-28T10:00:00Z",
        }),
      ]),
    );
    const [pending, recent] = rowsOf(section);
    expect(pending!.querySelector(".decisions__id")?.textContent).toBe("DEC-000001");
    expect(recent!.textContent).toContain("Answered · 2 h ago");
  });

  it("a row's context menu opens it, opens it in the Inbox window or copies its ID (WB-27)", async () => {
    const openInbox = vi.fn();
    const copy = vi.fn(async () => undefined);
    const notify = vi.fn();
    const pause = vi.fn();
    const countdown: AutoCountdown = {
      subscribe: () => () => undefined,
      secondsLeft: () => null,
      pause,
    };
    const { section, openView } = await show(summary([entry({})]), {
      openInbox,
      copy,
      notify,
      countdown,
    });
    const row = rowsOf(section)[0]!;
    row.focus();
    fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    let menu = screen.getByRole("menu", { name: "Actions for decision DEC-000001" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual(["Open", "Open in Inbox window", "Copy ID"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy ID" }));
    await act(async () => undefined);
    expect(copy).toHaveBeenCalledWith("DEC-000001");
    expect(notify).toHaveBeenCalledWith("Copied DEC-000001.", "info");
    fireEvent.contextMenu(row.closest("li")!, { clientX: 20, clientY: 30 });
    menu = screen.getByRole("menu", { name: "Actions for decision DEC-000001" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open in Inbox window" }));
    expect(openInbox).toHaveBeenCalledWith("p1", "DEC-000001");
    expect(pause).toHaveBeenCalledWith("p1", "DEC-000001");
    fireEvent.keyDown(row, { key: "ContextMenu" });
    menu = screen.getByRole("menu", { name: "Actions for decision DEC-000001" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open" }));
    expect(openView).toHaveBeenCalledWith("p1", "decision:DEC-000001");
  });

  it("shows auto mode's level in the footer; a click opens its setting (T-INV-48, WB-24)", async () => {
    const auto = createStore(() => ({
      byProject: { p1: { kind: "ready", settings: { level: "off", countdownSeconds: 10 } } },
      states: {},
      at: 0,
      reload: vi.fn(),
    })) as unknown as DecisionAutoStore;
    const { section, openView } = await show(summary([entry({})]), { auto });
    const chip = within(section).getByRole("button", {
      name: "Auto: Off. Open the auto mode setting",
    });
    expect(chip).not.toHaveClass("decisions-auto--on");
    fireEvent.click(chip);
    expect(openView).toHaveBeenCalledWith("p1", "settings");
    expect(settingsTabRequest.getState().section.p1).toEqual({
      tab: "project",
      id: "settings-widget-decisions",
      focus: true,
    });
    act(() =>
      auto.setState({
        byProject: {
          p1: { kind: "ready", settings: { level: "all_except_locked", countdownSeconds: 30 } },
        },
      } as never),
    );
    expect(
      within(section).getByRole("button", { name: /^Auto: All except locked · 30 s/ }),
    ).toHaveClass("decisions-auto--on");
  });

  it("follows pushed updates", async () => {
    const { section, push } = await show(summary([entry({})]));
    expect(rowsOf(section)).toHaveLength(1);
    push(summary([entry({}), entry({ id: "DEC-000002", title: "Second" })]));
    expect(rowsOf(section)).toHaveLength(2);
  });

  it("says when it does not follow changes", async () => {
    const { section } = await show(summary([entry({})]), {}, true);
    expect(section.textContent).toContain("Not updating by itself (channel closed)");
  });

  it("offers Initialize structure when the AI workspace has no decisions/ folder", async () => {
    const initialize = vi.fn(async () => undefined);
    const { section } = await show(
      summary([], { unavailable: { reason: "noFolder", detail: null } }),
      { initialize },
    );
    expect(section.textContent).toContain("has no decisions/ folder yet");
    fireEvent.click(within(section).getByRole("button", { name: "Initialize structure" }));
    expect(initialize).toHaveBeenCalledWith("p1");
    await act(async () => undefined);
  });

  it("explains an AI workspace that is not ready and one that cannot be read", async () => {
    const openSettings = vi.fn();
    const { section, push } = await show(
      summary([], { unavailable: { reason: "aiWorkspace", detail: "not trusted" } }),
      { openSettings },
    );
    expect(section.textContent).toContain("not ready (not trusted)");
    fireEvent.click(within(section).getByRole("button", { name: "Open Settings" }));
    expect(openSettings).toHaveBeenCalledWith("p1");
    push(summary([], { unavailable: { reason: "unreadable", detail: "permission denied" } }));
    expect(within(section).getByRole("alert").textContent).toContain(
      "cannot read the decisions/ folder: permission denied",
    );
  });

  it("shows decision text as inert text", async () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>‮evil';
    const { section } = await show(
      summary([entry({ title: hostile, blockedTasks: ["<b>T-1</b>"] })]),
    );
    expect(section.querySelector("img, script, b")).toBeNull();
    expect(section.textContent).toContain("<script>alert(2)</script>");
    expect(section.textContent).not.toContain("‮");
  });
});

/** The Decisions tab (TASK-000052) in a frame of its own, as ProjectView shows it. */
async function showTab(first: DecisionsSummary, extra: Partial<DecisionsWidgetServices> = {}) {
  vi.setSystemTime(NOW);
  const { decisions, push } = await storeWith(first);
  const openView = vi.fn();
  render(
    <WidgetFrame
      projectId="p1"
      definition={decisionsTab({ decisions, projectName: () => "my-project", ...extra })}
      domKey="decisions-tab"
      collapsed={false}
      standalone
      shown
      onCollapse={vi.fn()}
      openFile={vi.fn()}
      openView={openView}
    />,
  );
  await act(async () => undefined);
  return { decisions, push, openView };
}

describe("Decisions tab (TASK-000052)", () => {
  it("lists the pending decisions first (blocking first), then every answered and closed one", async () => {
    const closed = Array.from({ length: 6 }, (_, i) =>
      entry({ id: `DEC-00010${i}`, title: `Closed ${i}`, status: "answered", activeVersion: 1 }),
    );
    await showTab(
      summary([
        entry({ id: "DEC-000002", priority: "blocking", title: "Blocking one" }),
        entry({ id: "DEC-000001", title: "Normal one" }),
        entry({ id: "DEC-000009", status: "invalid", title: null }),
        entry({ id: "DEC-000008", status: "invalid", title: null }),
        entry({ id: "DEC-000007", status: "invalid", title: null }),
        entry({ id: "DEC-000006", status: "invalid", title: null }),
        ...closed,
      ]),
    );
    const waiting = screen.getByRole("region", { name: "Waiting for you" });
    expect(
      within(waiting)
        .getAllByRole("button")
        .map((b) => b.dataset.decisionRow),
    ).toEqual(["DEC-000002", "DEC-000001"]);
    expect(rowsOf(waiting)[0]).toHaveClass("decisions__row--blocking");
    expect(screen.getByRole("heading", { name: "Waiting for you 2" })).toBeInTheDocument();
    // Every invalid file (the widget lists INVALID_SHOWN), and every closed one (the widget: RECENT).
    expect(rowsOf(screen.getByRole("region", { name: "Invalid decision files" }))).toHaveLength(4);
    const history = screen.getByRole("region", { name: "Answered and closed" });
    expect(within(history).getByRole("heading")).toHaveTextContent("Answered and closed 6");
    expect(rowsOf(history).map((r) => r.dataset.decisionRow)).toEqual(closed.map((e) => e.id));
  });

  it("opens a decision as its Documents tab and offers the Decision Inbox window and History", async () => {
    const openInbox = vi.fn();
    const openHistory = vi.fn();
    const { openView } = await showTab(summary([entry({})]), { openInbox, openHistory });
    fireEvent.click(rowsOf(document.body)[0]!);
    expect(openView).toHaveBeenCalledWith("decision:DEC-000001");
    fireEvent.click(screen.getByRole("button", { name: "Open Decision Inbox window" }));
    expect(openInbox).toHaveBeenCalledWith("p1");
    fireEvent.click(screen.getByRole("button", { name: "History (0)" }));
    expect(openHistory).toHaveBeenCalledWith("p1");
  });

  it("with nothing waiting says so and lists none closed yet", async () => {
    await showTab(summary([]));
    expect(screen.getByRole("heading", { name: "Waiting for you 0" })).toBeInTheDocument();
    expect(screen.getByText(/No open decisions in my-project\./)).toBeInTheDocument();
    const history = screen.getByRole("region", { name: "Answered and closed" });
    expect(history).toHaveTextContent("None yet.");
  });

  it("lists the latest HISTORY_SHOWN closed decisions and points to History for the rest", async () => {
    const closed = Array.from({ length: HISTORY_SHOWN + 2 }, (_, i) =>
      entry({ id: `DEC-${String(100 + i).padStart(6, "0")}`, status: "withdrawn" }),
    );
    await showTab(summary(closed), { openHistory: vi.fn() });
    const history = screen.getByRole("region", { name: "Answered and closed" });
    expect(rowsOf(history)).toHaveLength(HISTORY_SHOWN);
    expect(history).toHaveTextContent(
      `The latest ${HISTORY_SHOWN} of ${HISTORY_SHOWN + 2}; the rest in History.`,
    );
  });

  it("the view's Esc returns to the row where it is shown, not to a row in a hidden tab", async () => {
    await showTab(summary([entry({})]));
    const row = rowsOf(document.body)[0]!;
    // In a hidden left-panel tab the row cannot take the focus.
    const panel = row.closest(".widget")!.parentElement!;
    panel.hidden = true;
    expect(returnToWidget("p1", "DEC-000001")).toBe(false);
    panel.hidden = false;
    let back = false;
    act(() => {
      back = returnToWidget("p1", "DEC-000001");
    });
    expect(back).toBe(true);
    expect(document.activeElement).toBe(row);
  });
});

describe("recentStatus", () => {
  it("names each closed state in plain words", () => {
    expect(recentStatus(entry({ status: "answered", provenance: "external" })).tip).toMatch(
      /outside Kodare/,
    );
    expect(recentStatus(entry({ status: "invalid" })).text).toBe("Invalid file");
    expect(recentStatus(entry({ status: "pending" })).text).toBe("Waiting for you");
  });
});

describe("pending badges", () => {
  const project = (id: string, name: string) =>
    ({ id, name, root: `/p/${name}` }) as unknown as OpenProject;

  it("words", () => {
    expect(pendingText({ pending: 1, blocking: 0 })).toBe("1 decision waiting for you");
    expect(pendingText({ pending: 3, blocking: 1 })).toBe(
      "3 decisions waiting for you, 1 blocking",
    );
  });

  it("show the pending count, emphasise blocking and hide at 0", async () => {
    const { decisions, push } = await storeWith(summary([entry({})]));
    render(<DecisionBadge decisions={decisions} projectId="p1" />);
    const badge = screen.getByRole("img", { name: "1 decision waiting for you" });
    expect(badge.textContent).toBe("1");
    expect(badge.className).not.toContain("blocking");
    push(summary([entry({}), entry({ id: "DEC-000002", priority: "blocking" })]));
    const blocking = screen.getByRole("img", { name: "2 decisions waiting for you, 1 blocking" });
    expect(blocking.textContent).toBe("2!");
    expect(blocking.className).toContain("decision-badge--blocking");
    push(summary([entry({ status: "answered" })]));
    expect(screen.queryByTestId("decision-badge")).toBeNull();
    push(summary([entry({})], { unavailable: { reason: "unreadable", detail: null } }));
    expect(screen.queryByTestId("decision-badge")).toBeNull();
  });

  it("sit on the project tab, only on that project's tab, and describe it", async () => {
    const { decisions, push } = await storeWith(summary([]));
    render(
      <ProjectTabs
        projects={[project("p1", "alpha"), project("p2", "beta")]}
        activeId="p1"
        explorerVisible
        documentsVisible
        onActivate={vi.fn()}
        onClose={vi.fn()}
        onOpen={vi.fn()}
        onToggleExplorer={vi.fn()}
        onToggleDocuments={vi.fn()}
        decisions={decisions as DecisionsStore}
      />,
    );
    expect(screen.queryByTestId("decision-badge")).toBeNull();
    expect(
      screen.getByRole("button", { name: "alpha" }).getAttribute("aria-describedby"),
    ).toBeNull();
    push(summary([entry({ priority: "blocking" })]));
    const badges = screen.getAllByTestId("decision-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0]!.id).toBe("tab-decisions-p1");
    expect(screen.getByRole("button", { name: "alpha" }).getAttribute("aria-describedby")).toBe(
      "tab-decisions-p1",
    );
    expect(
      screen.getByRole("button", { name: "beta" }).getAttribute("aria-describedby"),
    ).toBeNull();
  });
});
