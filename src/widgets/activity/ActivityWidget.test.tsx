// T-M12-02 — the Activity stream and widget (AC-M12-03, AC-M12-04, AC-M12-06, REQ-ACT-02).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ActivityEvent, ActivityView, EffectiveSettings } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import { activityWidget } from "./ActivityWidget";
import { describeEvent, streamRows, timeText } from "./stream";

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
    expect(rows.find((r) => r.text === "Saved src/a.ts")!.path).toBe("src/a.ts");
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
    expect(
      describeEvent(ev(0, "session", "session.appeared", { id: "job1", state: "working" })).text,
    ).toBe("Session job1 appeared (working)");
    expect(
      describeEvent(ev(0, "session", "session.disappeared", { sessionId: "abcdef123456" })).text,
    ).toBe("Session abcdef12 ended");
    expect(
      describeEvent(ev(0, "kodare", "jira.transition", { key: "A-1", transition: "5" })).text,
    ).toBe("Moved A-1 (transition 5)");
    // An answer given in Kodare and a correction (T-DEC-05); a record without an id still says what it is.
    expect(
      describeEvent(
        ev(0, "kodare", "decision.answered", { decisionId: "DEC-000012", answerVersion: 1 }),
      ),
    ).toEqual({ text: "Decision answered: DEC-000012", path: null, decision: "DEC-000012" });
    expect(
      describeEvent(
        ev(0, "kodare", "decision.answered", { decisionId: "DEC-000012", answerVersion: 2 }),
      ).text,
    ).toBe("Decision answered: DEC-000012 (correction, version 2)");
    // Claude's proposal committed in auto mode (T-M6-04, D-165).
    expect(
      describeEvent(
        ev(0, "kodare", "decision.answered", {
          decisionId: "DEC-000013",
          answerVersion: 1,
          autoCountdownSeconds: 10,
        }),
      ).text,
    ).toBe(
      "Decision answered automatically by Claude Code: DEC-000013 (proposal accepted after 10 s)",
    );
    expect(describeEvent(ev(0, "kodare", "decision.answered", {})).text).toBe(
      "Decision answered: a decision",
    );
    expect(describeEvent(ev(0, "kodare", "initialization.delivered", {})).text).toBe(
      "initialization.delivered",
    );
    // Hidden characters in recorded text are made visible.
    expect(describeEvent(ev(0, "kodare", "document.saved", { path: "a‮b" })).text).toBe(
      "Saved a�b",
    );
    // A file of the AI workspace outside the project is named but not opened as a project path (T-M5-02).
    expect(
      describeEvent(ev(0, "kodare", "document.saved", { path: "n.md", root: "aiWorkspace" })),
    ).toEqual({ text: "Saved n.md in the AI workspace", path: null });
  });
});

async function show(view: ActivityView) {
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
      services={{ widgets: [activityWidget(() => source)], settings, openFile, openView }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { openFile, openView, section: screen.getByRole("region", { name: /Activity/ }) };
}

describe("Activity widget", () => {
  it("lists the stream, shows all or one source with counts, and opens a saved file (AC-M12-03, F14-15)", async () => {
    const { openFile, section } = await show(VIEW);
    const list = within(section).getByRole("list", { name: "Activity" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    expect(list).toHaveTextContent(/observed (2026-11-27 )?10:20/);
    expect(within(section).getByRole("radio", { name: /All/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const git = within(section).getByRole("radio", { name: /Git/ });
    expect(git).toHaveTextContent("2");
    fireEvent.click(git);
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(git).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(section).getByRole("radio", { name: /Kodare/ }));
    fireEvent.click(within(section).getByRole("button", { name: "Saved src/a.ts" }));
    expect(openFile).toHaveBeenCalledWith("p1", "src/a.ts");
    fireEvent.click(within(section).getByRole("radio", { name: /All/ }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
  });

  it("an answered decision's line opens the decision; one without a valid id is plain text (T-M7-05)", async () => {
    const { openView, section } = await show({
      ...VIEW,
      git: null,
      events: [
        ev(at(10, 0), "kodare", "decision.answered", {
          decisionId: "DEC-000012",
          answerVersion: 1,
        }),
        ev(at(10, 1), "kodare", "decision.answered", { decisionId: "../x", answerVersion: 1 }),
      ],
    });
    fireEvent.click(within(section).getByRole("button", { name: "Decision answered: DEC-000012" }));
    expect(openView).toHaveBeenCalledWith("p1", "decision:DEC-000012");
    expect(within(section).queryByRole("button", { name: /\.\.\/x/ })).toBeNull();
    expect(section).toHaveTextContent("Decision answered: ../x");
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
    expect(section).toHaveTextContent("Not in a Git repository");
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

  it("says when there is nothing yet", async () => {
    const { section } = await show({
      ...VIEW,
      events: [],
      git: { kind: "gitMissing" },
      worklog: null,
    });
    expect(section).toHaveTextContent("No activity yet.");
    expect(section).toHaveTextContent("Git was not found");
  });
});
