// T-M12-02 — the Activity stream and widget (AC-M12-03, AC-M12-04, AC-M12-06, REQ-ACT-02); T-INV-54 — the event kinds
// of DEC-000014 `activity_events`, folded session changes, the row cap, day headings, the kept choice, the keyboard and
// the rows' menu.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ActivityEvent, ActivityView, EffectiveSettings } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import {
  activityWidget,
  MAX_ROWS,
  shownOf,
  type ActivityServices,
  type Shown,
} from "./ActivityWidget";
import { clearSelection, mouseClick, selectText } from "../../test/selection";
import {
  byDay,
  dayHeading,
  describeEvent,
  foldSessions,
  rowTime,
  streamRows,
  timeText,
  type StreamRow,
} from "./stream";

const at = (h: number, m: number) => new Date(2026, 10, 27, h, m).getTime();

const ev = (
  ts: number,
  source: ActivityEvent["source"],
  kind: string,
  data: object,
): ActivityEvent => ({
  version: 1,
  ts,
  source,
  kind,
  data: data as Record<string, unknown>,
});

const VIEW: ActivityView = {
  events: [
    ev(at(10, 5), "kodare", "document.saved", { path: "src/a.ts" }),
    ev(at(10, 20), "session", "session.changed", {
      observed: true,
      sessionId: "61e78387-fb36-4009",
      name: "an AI-written title",
      status: "idle",
      before: { status: "busy" },
    }),
    ev(at(10, 30), "kodare", "jira.transition", { key: "ABC-1", transition: "31", to: "Done" }),
  ],
  skipped: 0,
  otherVersion: 0,
  git: {
    kind: "commits",
    commits: [
      { hash: "bbb2222", subject: "Second", author: "Ada", time: at(10, 25) / 1000 },
      { hash: "aaa1111", subject: "First", author: "Bo", time: at(9, 0) / 1000 },
    ],
    more: false,
    tag: null,
  },
  gitError: null,
  worklog: { root: "project", path: "workspace/worklog/worklog.md" },
};

/** A state change of session `id`, `from` → `to`, at minute `m` past ten. */
const flip = (m: number, id: string, from: string, to: string) =>
  ev(at(10, m), "session", "session.changed", { id, state: to, before: { state: from } });

describe("Activity stream", () => {
  it("merges commits and stored events newest first, each with its source (AC-M12-03)", () => {
    const rows = streamRows(VIEW);
    expect(rows.map((r) => [r.source, r.text])).toEqual([
      ["kodare", "Moved ABC-1 to Done"],
      ["git", "Second — Ada"],
      ["session", "Session 61e78387: busy → idle"],
      ["kodare", "Saved src/a.ts"],
      ["git", "First — Bo"],
    ]);
    expect(rows.find((r) => r.source === "session")!.observed).toBe(true);
    expect(rows.find((r) => r.text === "Saved src/a.ts")!.target).toEqual({
      kind: "file",
      path: "src/a.ts",
    });
    expect(rows[1]!.target).toEqual({ kind: "commit", hash: "bbb2222" });
    expect(rows[0]!.target).toEqual({ kind: "jira", key: "ABC-1" });
  });

  it("keeps an event's key when older events drop off the front", () => {
    const keys = streamRows(VIEW)
      .filter((r) => r.source !== "git")
      .map((r) => r.key);
    const later = streamRows({ ...VIEW, events: VIEW.events.slice(1) })
      .filter((r) => r.source !== "git")
      .map((r) => r.key);
    expect(keys.slice(0, 2)).toEqual(later);
  });

  it("never shows a session's name (it may be AI-generated, AC-M12-04)", () => {
    expect(streamRows(VIEW).some((r) => r.text.includes("AI-written"))).toBe(false);
  });

  it("labels observations with the observed time (REQ-ACT-02)", () => {
    const now = new Date(2026, 10, 27, 12, 0);
    expect(timeText(at(10, 20), true, now)).toBe("observed 10:20");
    expect(timeText(at(10, 20), false, now)).toBe("10:20");
    expect(timeText(new Date(2026, 10, 26, 8, 5).getTime(), false, now)).toBe("2026-11-26 08:05");
  });

  it("describes every kind from its facts; an unknown kind shows the kind", () => {
    const text = (kind: string, data: object, source: ActivityEvent["source"] = "kodare") =>
      describeEvent(ev(0, source, kind, data)).text;
    expect(text("session.appeared", { id: "job1", state: "working" }, "session")).toBe(
      "Session job1 appeared (working)",
    );
    expect(text("session.disappeared", { sessionId: "abcdef123456" }, "session")).toBe(
      "Session abcdef12 ended",
    );
    expect(text("jira.transition", { key: "A-1", transition: "5" })).toBe(
      "Moved A-1 (transition 5)",
    );
    // An answer given in Kodare and a correction (T-DEC-05); a record without an id still says what it is.
    expect(
      describeEvent(
        ev(0, "kodare", "decision.answered", { decisionId: "DEC-000012", answerVersion: 1 }),
      ),
    ).toEqual({
      text: "Decision answered: DEC-000012",
      target: { kind: "decision", id: "DEC-000012" },
    });
    expect(text("decision.answered", { decisionId: "DEC-000012", answerVersion: 2 })).toBe(
      "Decision answered: DEC-000012 (correction, version 2)",
    );
    // Claude's proposal committed in auto mode (T-M6-04, D-165).
    expect(
      text("decision.answered", {
        decisionId: "DEC-000013",
        answerVersion: 1,
        autoCountdownSeconds: 10,
      }),
    ).toBe(
      "Decision answered automatically by Claude Code: DEC-000013 (proposal accepted after 10 s)",
    );
    expect(text("decision.answered", {})).toBe("Decision answered: a decision");
    expect(text("initialization.delivered", { how: "started" })).toBe(
      "Initialization: Claude Code started with Kodare's line",
    );
    expect(text("initialization.delivered", {})).toBe(
      "Initialization: the line was sent to Claude Code",
    );
    // Hidden characters in recorded text are made visible.
    expect(text("document.saved", { path: "a‮b" })).toBe("Saved a�b");
    // A file of the AI workspace outside the project is named but not opened as a project path (T-M5-02).
    expect(
      describeEvent(ev(0, "kodare", "document.saved", { path: "n.md", root: "aiWorkspace" })),
    ).toEqual({ text: "Saved n.md in the AI workspace", target: null });
  });

  it("describes the kinds of DEC-000014 `activity_events` and what each opens (T-INV-54)", () => {
    const d = (kind: string, data: object) => describeEvent(ev(0, "kodare", kind, data));
    expect(d("decision.created", { decisionId: "DEC-000020" })).toEqual({
      text: "Decision created: DEC-000020",
      target: { kind: "decision", id: "DEC-000020" },
    });
    expect(d("decision.closed", { decisionId: "DEC-000020", status: "withdrawn" }).text).toBe(
      "Decision withdrawn: DEC-000020",
    );
    expect(
      d("decision.closed", {
        decisionId: "DEC-000020",
        status: "superseded",
        supersededBy: "DEC-000021",
      }).text,
    ).toBe("Decision superseded: DEC-000020 by DEC-000021");
    expect(d("github.replied", { repo: "octo/hello", number: 7 })).toEqual({
      text: "Replied in a review thread on octo/hello#7",
      target: { kind: "pr", repo: "octo/hello", number: 7 },
    });
    expect(d("github.resolved", { repo: "octo/hello", number: 7, resolved: true }).text).toBe(
      "Resolved a review thread on octo/hello#7",
    );
    expect(d("github.resolved", { repo: "octo/hello", number: 7, resolved: false }).text).toBe(
      "Unresolved a review thread on octo/hello#7",
    );
    expect(d("github.commented", { repo: "octo/hello", number: 7 }).text).toBe(
      "Commented on octo/hello#7",
    );
    expect(d("jira.commented", { key: "ABC-12" })).toEqual({
      text: "Commented on ABC-12",
      target: { kind: "jira", key: "ABC-12" },
    });
    expect(d("file.renamed", { path: "src/a.ts", to: "src/b.ts" })).toEqual({
      text: "Renamed src/a.ts to src/b.ts",
      target: { kind: "file", path: "src/b.ts" },
    });
    expect(d("file.moved", { path: "a.md", to: "docs/a.md" }).text).toBe("Moved a.md to docs/a.md");
    // A folder, a file of the outside AI workspace and a trashed entry open nothing.
    expect(d("file.moved", { path: "src", to: "lib/src", folder: true })).toEqual({
      text: "Moved folder src to lib/src",
      target: null,
    });
    expect(d("file.renamed", { path: "n.md", to: "m.md", root: "aiWorkspace" })).toEqual({
      text: "Renamed n.md to m.md in the AI workspace",
      target: null,
    });
    expect(d("file.trashed", { path: "old.md" })).toEqual({
      text: "Moved old.md to the trash",
      target: null,
    });
    // Facts that are not what they claim open nothing (a bad ID, repository or key).
    expect(d("decision.created", { decisionId: "../x" }).target).toBeNull();
    expect(d("github.replied", { repo: "../x", number: 7 }).target).toBeNull();
    expect(d("github.replied", { repo: "octo/hello", number: -1 }).target).toBeNull();
    expect(d("jira.commented", { key: "not a key" }).target).toBeNull();
  });

  it("folds three or more consecutive changes of one session into one row (WB-15)", () => {
    const rows = streamRows({
      ...VIEW,
      git: null,
      events: [
        flip(1, "s1", "busy", "idle"),
        flip(2, "s1", "idle", "busy"),
        flip(3, "s1", "busy", "idle"),
        flip(4, "s1", "idle", "busy"),
        ev(at(10, 5), "kodare", "document.saved", { path: "x.md" }),
        flip(6, "s1", "busy", "idle"),
        flip(7, "s2", "idle", "busy"),
        flip(8, "s1", "idle", "busy"),
      ],
    });
    const folded = foldSessions(rows);
    expect(folded.map((r) => r.text)).toEqual([
      "Session s1: idle → busy",
      "Session s2: idle → busy",
      "Session s1: busy → idle",
      "Saved x.md",
      "Session s1: busy ⇄ idle ×4, now busy",
    ]);
    const fold = folded[4]!;
    expect(fold.folded).toHaveLength(4);
    expect(fold.observed).toBe(true);
    expect(fold.ts).toBe(at(10, 4));
    // More than three states are counted, not named.
    const many = foldSessions(
      streamRows({
        ...VIEW,
        git: null,
        events: [flip(1, "s1", "a", "b"), flip(2, "s1", "b", "c"), flip(3, "s1", "c", "d")],
      }),
    );
    expect(many.map((r) => r.text)).toEqual(["Session s1: 3 state changes, now d"]);
  });

  it("groups by day under headings, with relative times today and absolute ones in the tooltip (D-196)", () => {
    const now = new Date(2026, 10, 27, 12, 0);
    expect(dayHeading(at(10, 0), now)).toBe("Today");
    expect(dayHeading(new Date(2026, 10, 26, 9, 0).getTime(), now)).toBe("Yesterday");
    expect(dayHeading(new Date(2026, 10, 24, 9, 0).getTime(), now)).toBe("Tuesday 24 November");
    expect(dayHeading(new Date(2025, 11, 31, 9, 0).getTime(), now)).toBe(
      "Wednesday 31 December 2025",
    );
    const row = (ts: number, observed = false): StreamRow => ({
      key: String(ts),
      ts,
      source: observed ? "session" : "kodare",
      text: "x",
      observed,
      target: null,
      ref: null,
    });
    expect(rowTime(row(at(11, 55)), now.getTime())).toEqual({
      text: "5 min ago",
      title: "2026-11-27 11:55",
    });
    expect(rowTime(row(new Date(2026, 10, 26, 8, 5).getTime(), true), now.getTime())).toEqual({
      text: "observed 08:05",
      title: "2026-11-26 08:05, when Kodare observed it (not the exact time)",
    });
    const days = byDay([row(at(11, 0)), row(at(9, 0)), row(new Date(2026, 10, 26, 9).getTime())]);
    expect(days.map((d) => [d.day, d.rows.length])).toEqual([
      ["2026-11-27", 2],
      ["2026-11-26", 1],
    ]);
  });

  it("takes an unknown saved choice for all", () => {
    expect(shownOf("git")).toBe("git");
    expect(shownOf("nonsense")).toBe("all");
    expect(shownOf(undefined)).toBe("all");
  });
});

async function show(view: ActivityView, services: ActivityServices = {}) {
  const source = createSource<ActivityView>({ fetch: async () => view, interval: null });
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "activity", visible: true }] },
    } as unknown as EffectiveSettings,
  });
  const openFile = vi.fn();
  const openView = vi.fn();
  render(
    <WorkspacePanel
      projectId="p1"
      services={{ widgets: [activityWidget(() => source, services)], settings, openFile, openView }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { openFile, openView, section: screen.getByRole("region", { name: /Activity/ }) };
}

/** A row's button by the start of its text. */
const rowNamed = (section: HTMLElement, text: string) =>
  within(section).getByRole("button", {
    name: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `),
  });

describe("Activity widget", () => {
  it("a commit opens its commit document (T-INV-36, WA-07)", async () => {
    const { openView, section } = await show(VIEW);
    fireEvent.click(rowNamed(section, "bbb2222 Second — Ada"));
    expect(openView).toHaveBeenCalledWith("p1", "commit:bbb2222");
  });

  it("lists the stream, shows all or one source with counts, and opens a saved file (AC-M12-03, F14-15)", async () => {
    const { openFile, section } = await show(VIEW);
    const stream = within(section).getByRole("group", { name: "Activity" });
    expect(within(stream).getAllByRole("listitem")).toHaveLength(5);
    expect(stream).toHaveTextContent(/observed 10:20/);
    // One heading for the day (the rows' times are the clock times of an earlier day).
    expect(within(stream).getAllByRole("heading")).toHaveLength(1);
    expect(within(section).getByRole("radio", { name: /All/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const git = within(section).getByRole("radio", { name: /Git/ });
    expect(git).toHaveTextContent("2");
    fireEvent.click(git);
    expect(within(stream).getAllByRole("listitem")).toHaveLength(2);
    expect(git).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(section).getByRole("radio", { name: /Kodare/ }));
    fireEvent.click(rowNamed(section, "Saved src/a.ts"));
    expect(openFile).toHaveBeenCalledWith("p1", "src/a.ts");
    fireEvent.click(within(section).getByRole("radio", { name: /All/ }));
    expect(within(stream).getAllByRole("listitem")).toHaveLength(5);
  });

  it("names the source on each row only while all are shown (WB-17)", async () => {
    const { section } = await show(VIEW);
    expect(rowNamed(section, "Saved src/a.ts")).toHaveTextContent("Kodare ·");
    fireEvent.click(within(section).getByRole("radio", { name: /Kodare/ }));
    expect(rowNamed(section, "Saved src/a.ts")).not.toHaveTextContent("Kodare ·");
  });

  it("the source choice is one tab stop with arrow keys and is kept through its service (WB-17)", async () => {
    let saved: string | undefined = "kodare";
    const listeners = new Set<() => void>();
    const set = vi.fn((_: string, shown: Shown) => {
      saved = shown;
      listeners.forEach((l) => l());
    });
    const { section } = await show(VIEW, {
      choice: {
        get: () => saved,
        set,
        subscribe: (l) => {
          listeners.add(l);
          return () => void listeners.delete(l);
        },
      },
    });
    const kodare = within(section).getByRole("radio", { name: /Kodare/ });
    expect(kodare).toHaveAttribute("aria-checked", "true");
    expect(kodare).toHaveAttribute("tabindex", "0");
    expect(within(section).getByRole("radio", { name: /All/ })).toHaveAttribute("tabindex", "-1");
    kodare.focus();
    fireEvent.keyDown(kodare, { key: "ArrowRight" });
    expect(set).toHaveBeenLastCalledWith("p1", "session");
    const session = within(section).getByRole("radio", { name: /Claude Code/ });
    expect(session).toHaveAttribute("aria-checked", "true");
    expect(session).toHaveFocus();
    fireEvent.keyDown(session, { key: "Home" });
    expect(set).toHaveBeenLastCalledWith("p1", "all");
  });

  it("the rows are one tab stop: arrows move, Enter opens (T-INV-54)", async () => {
    const { openView, section } = await show(VIEW);
    const rows = within(within(section).getByRole("group", { name: "Activity" })).getAllByRole(
      "button",
    );
    expect(rows.map((r) => r.getAttribute("tabindex"))).toEqual(["0", "-1", "-1", "-1", "-1"]);
    rows[0]!.focus();
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(rows[1]).toHaveFocus();
    expect(rows[1]).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(rows[1]!, { key: "End" });
    expect(rows[4]).toHaveFocus();
    fireEvent.keyDown(rows[4]!, { key: "Home" });
    expect(rows[0]).toHaveFocus();
    // The Jira row opens its issue; Enter on a button clicks it.
    fireEvent.click(rows[0]!);
    expect(openView).toHaveBeenCalledWith("p1", "jira:ABC-1");
    // A row that opens nothing says so.
    expect(rowNamed(section, "Session 61e78387: busy → idle")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("opens decisions and pull requests from their rows (T-INV-54)", async () => {
    const { openView, section } = await show({
      ...VIEW,
      git: null,
      events: [
        ev(at(10, 0), "kodare", "decision.created", { decisionId: "DEC-000020" }),
        ev(at(10, 1), "kodare", "github.replied", { repo: "octo/hello", number: 7 }),
        ev(at(10, 2), "kodare", "decision.answered", { decisionId: "../x", answerVersion: 1 }),
      ],
    });
    fireEvent.click(rowNamed(section, "Decision created: DEC-000020"));
    expect(openView).toHaveBeenCalledWith("p1", "decision:DEC-000020");
    fireEvent.click(rowNamed(section, "Replied in a review thread on octo/hello#7"));
    expect(openView).toHaveBeenCalledWith("p1", "github:octo/hello#7");
    fireEvent.click(rowNamed(section, "Decision answered: ../x"));
    expect(openView).toHaveBeenCalledTimes(2);
  });

  it("a fold opens and closes with Enter and the arrow keys; its changes join the rows (WB-15)", async () => {
    const { section } = await show({
      ...VIEW,
      git: null,
      events: [
        flip(1, "s1", "busy", "idle"),
        flip(2, "s1", "idle", "busy"),
        flip(3, "s1", "busy", "idle"),
      ],
    });
    const fold = rowNamed(section, "Session s1: busy ⇄ idle ×3, now idle");
    expect(fold).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "true");
    const changes = within(section).getByRole("list", { name: "The changes" });
    expect(within(changes).getAllByRole("button")).toHaveLength(3);
    fold.focus();
    fireEvent.keyDown(fold, { key: "ArrowDown" });
    expect(within(changes).getAllByRole("button")[0]).toHaveFocus();
    fireEvent.keyDown(fold, { key: "ArrowLeft" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(within(section).queryByRole("list", { name: "The changes" })).toBeNull();
    fireEvent.keyDown(fold, { key: "ArrowRight" });
    expect(fold).toHaveAttribute("aria-expanded", "true");
  });

  it("the menu opens and copies, with notices; the focus goes back to the row (T-UX-01)", async () => {
    const copy = vi.fn(async () => undefined);
    const notify = vi.fn();
    const { openFile, section } = await show(VIEW, { copy, notify });
    const row = rowNamed(section, "Saved src/a.ts");
    row.focus();
    fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    const menu = screen.getByRole("menu", { name: "Actions for Saved src/a.ts" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Open the file", "Copy path", "Copy line"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy path" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith("Copied the path.", "info"));
    expect(copy).toHaveBeenCalledWith("src/a.ts");
    await waitFor(() => expect(row).toHaveFocus());
    // A failed copy says why, as an error.
    copy.mockRejectedValueOnce(new Error("no clipboard"));
    fireEvent.contextMenu(row, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy line" }));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Could not copy the line: no clipboard", "error"),
    );
    fireEvent.contextMenu(row, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open the file" }));
    expect(openFile).toHaveBeenCalledWith("p1", "src/a.ts");
  });

  it("says how many older rows are not shown past the cap (WB-15)", async () => {
    const events = Array.from({ length: MAX_ROWS + 4 }, (_, i) =>
      ev(at(8, 0) + i * 1000, "kodare", "document.saved", { path: `f${i}.md` }),
    );
    const { section } = await show({ ...VIEW, git: null, events });
    expect(within(section).getByRole("radio", { name: /All/ })).toHaveTextContent(
      String(MAX_ROWS + 4),
    );
    expect(within(section).getAllByRole("listitem")).toHaveLength(MAX_ROWS);
    expect(section).toHaveTextContent(`4 older rows are not shown. The newest ${MAX_ROWS} are.`);
  });

  it("the stream's text can be selected: a drag-selection in a line does not open it (T-INV-13, WA-35)", async () => {
    const { openFile, section } = await show(VIEW);
    expect(section.querySelector(".widget__body")).toHaveClass("selectable");
    const row = rowNamed(section, "Saved src/a.ts");
    expect(row).toHaveAttribute("data-selectable-row");
    selectText(row);
    mouseClick(row);
    expect(openFile).not.toHaveBeenCalled();
    clearSelection();
    mouseClick(row);
    expect(openFile).toHaveBeenCalledWith("p1", "src/a.ts");
  });

  it("has no worklog link (F14-15)", async () => {
    const { section } = await show(VIEW);
    expect(within(section).queryByRole("button", { name: "Worklog" })).toBeNull();
    expect(section).not.toHaveTextContent("Authored");
  });

  it("without a worklog or a repository it still shows Kodare's events (AC-M12-04, AC-M12-06)", async () => {
    const { section } = await show({
      ...VIEW,
      git: { kind: "notRepository" },
      worklog: null,
      skipped: 2,
    });
    expect(section).toHaveTextContent(
      "This folder is not in a Git repository. No commits are shown.",
    );
    expect(section).toHaveTextContent("2 stored activity lines could not be read");
    expect(within(section).getAllByRole("listitem")).toHaveLength(3);
  });

  it("with more commits than read, older events are left out and the start is named (F-M12-R-03)", async () => {
    const view: ActivityView = {
      ...VIEW,
      git: { ...(VIEW.git as Extract<ActivityView["git"], { kind: "commits" }>), more: true },
      otherVersion: 1,
      events: [...VIEW.events, ev(at(8, 0), "kodare", "document.saved", { path: "old.md" })],
    };
    expect(streamRows(view).some((r) => r.text.includes("old.md"))).toBe(false);
    const { section } = await show(view);
    expect(section).toHaveTextContent(/Since (2026-11-27 )?09:00: the last 2 commits/);
    expect(section).toHaveTextContent("1 stored event is from another version of Kodare");
  });

  it("says when there is nothing yet, also for one source", async () => {
    const { section } = await show({
      ...VIEW,
      events: [],
      git: { kind: "gitMissing" },
      worklog: null,
    });
    expect(section).toHaveTextContent("No activity yet.");
    expect(section).toHaveTextContent("Git was not found");
    fireEvent.click(within(section).getByRole("radio", { name: /Claude Code/ }));
    expect(section).toHaveTextContent("No Claude Code activity yet.");
  });
});
