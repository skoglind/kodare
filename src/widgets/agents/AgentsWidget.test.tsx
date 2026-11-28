// T-M10-03 — the Agents widget (AC-M10-05); T-CHG-19 — its count, and no Show output / Attach.
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AgentSession, AgentsList, ClaudeStatus, EffectiveSettings } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import { agentsWidget, runningCount, shownCwd } from "./AgentsWidget";

const S = (patch: Partial<AgentSession>): AgentSession => ({
  id: null,
  sessionId: null,
  pid: null,
  cwd: null,
  kind: null,
  startedAt: null,
  name: null,
  state: null,
  status: null,
  waitingFor: null,
  projects: [],
  ...patch,
});

const RUNNING: AgentsList = {
  kind: "sessions",
  sessions: [
    S({
      sessionId: "61e78387-fb36-4009",
      name: "here",
      cwd: "/p/proj/src",
      kind: "interactive",
      status: "busy",
      startedAt: Date.now() - 5 * 60_000,
      projects: ["p1"],
    }),
    // A sibling folder with a common prefix is not in the project (the backend's match says so).
    S({ sessionId: "aaaaaaaa-1", name: "sibling", cwd: "/p/proj-other", state: "working" }),
  ],
};
const WITH_DONE: AgentsList = {
  kind: "sessions",
  sessions: [
    ...RUNNING.sessions,
    S({ id: "d8da2696", name: "old job", state: "done", projects: ["p1"] }),
  ],
};

async function show(
  running: AgentsList = RUNNING,
  agents = { max: 10, showCompleted: false },
  hook: ClaudeStatus | null = null,
  withDone: AgentsList = WITH_DONE,
) {
  const all = vi.fn(async () => withDone);
  const sources = [
    createSource<AgentsList>({ fetch: async () => running, interval: null }),
    createSource<AgentsList>({ fetch: all, interval: null }),
  ];
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "agents", visible: true }], agents },
    } as unknown as EffectiveSettings,
  });
  render(
    <WorkspacePanel
      projectId="p1"
      services={{
        widgets: [
          agentsWidget({
            source: (a) => sources[a ? 1 : 0]!,
            rootOf: () => "/p/proj",
            hookStatus: () => hook,
            settings,
          }),
        ],
        settings,
        openFile: vi.fn(),
        openView: vi.fn(),
      }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { all, settings, section: screen.getByRole("region", { name: /Agents/ }) };
}

const names = (section: HTMLElement) =>
  within(section)
    .queryAllByRole("listitem")
    .map((li) => li.querySelector(".agents__name")!.textContent);

describe("Agents widget", () => {
  it("this project by default: name, short ID, relative folder, kind, status, start time; nothing inferred", async () => {
    const { section } = await show();
    expect(names(section)).toEqual(["here"]);
    const row = within(section).getByRole("listitem");
    expect(row).toHaveTextContent("61e78387");
    expect(row).toHaveTextContent("busy");
    expect(row).toHaveTextContent("src · interactive · started");
    expect(row).toHaveTextContent("5 min ago");
    expect(row).not.toHaveTextContent(/progress|task/i);
  });

  it("only this project's sessions, no scope choice; finished ones and the count come from settings (F14-07, -14)", async () => {
    const { section, all } = await show();
    expect(within(section).queryByRole("button", { name: "All" })).toBeNull();
    expect(within(section).queryByRole("checkbox")).toBeNull();
    expect(all).not.toHaveBeenCalled();
    cleanup();
    const withDone = await show(RUNNING, { max: 10, showCompleted: true });
    expect(withDone.all).toHaveBeenCalledTimes(1);
    expect(names(withDone.section)).toEqual(["here", "old job"]);
    cleanup();
    const one = await show(RUNNING, { max: 1, showCompleted: true });
    expect(names(one.section)).toEqual(["here"]);
    expect(one.section).toHaveTextContent("1 more not shown");
  });

  it("unknown fields are unknown; no claude is said plainly", async () => {
    const { section } = await show({ kind: "sessions", sessions: [S({ projects: ["p1"] })] });
    expect(within(section).getByRole("listitem")).toHaveTextContent("unnamed");
    expect(within(section).getByRole("listitem")).toHaveTextContent("state unknown");
    expect(within(section).getByRole("listitem")).toHaveTextContent("unknown folder");
  });

  it("cli missing", async () => {
    const { section } = await show({ kind: "cliMissing" });
    expect(section).toHaveTextContent("Claude Code was not found.");
    expect(shownCwd("/p/proj", "/p/proj")).toBe(".");
    expect(shownCwd("/p/projx", "/p/proj")).toBe("/p/projx");
  });
});

describe("count and list agree (T-CHG-19)", () => {
  const hook = (backgroundTasks: number | null): ClaudeStatus => ({
    state: "idle",
    event: "Stop",
    detail: backgroundTasks ? "background" : null,
    sessionId: "61e78387-fb36-4009",
    backgroundTasks,
    at: 1,
    usage: null,
  });
  const header = (section: HTMLElement) =>
    section.querySelector(".widget__count")?.textContent ?? null;

  // The user's report: Claude Code said 10 background tasks, the widget listed 2. Of `claude agents --json`, two
  // sessions are this project's (the interactive one and a background job), one is another project's; the other
  // ten are Claude Code's own background tasks in the interactive session (subagents, shells), which the CLI does
  // not list as sessions and the Stop hook counts.
  const REPORT: AgentsList = {
    kind: "sessions",
    sessions: [
      S({
        sessionId: "61e78387-fb36-4009",
        name: "main",
        kind: "interactive",
        status: "idle",
        projects: ["p1"],
      }),
      S({
        id: "d8da2696",
        sessionId: "d8da2696-x",
        name: "job",
        kind: "background",
        state: "working",
        projects: ["p1"],
      }),
      S({
        sessionId: "bbbbbbbb-2",
        name: "elsewhere",
        cwd: "/q/other",
        kind: "interactive",
        projects: ["p2"],
      }),
    ],
  };

  it("the header counts the sessions the list shows; other folders and in-session tasks are said apart", async () => {
    const { section } = await show(REPORT, { max: 10, showCompleted: false }, hook(10));
    expect(names(section)).toEqual(["main", "job"]);
    expect(header(section)).toBe("2");
    expect(runningCount(REPORT, "p1")).toBe(2);
    expect(section).toHaveTextContent("2 sessions run in this project");
    expect(section).toHaveTextContent("1 session of other folders not listed");
    expect(section).toHaveTextContent("had 10 background tasks running when its last turn ended");
    expect(section).toHaveTextContent("not sessions of their own");
  });

  it("no background-task line without hook data or with none running; one session in the singular", async () => {
    const one: AgentsList = {
      kind: "sessions",
      sessions: [REPORT.kind === "sessions" ? REPORT.sessions[0]! : S({})],
    };
    const { section } = await show(one, { max: 10, showCompleted: false }, hook(0));
    expect(header(section)).toBe("1");
    expect(section).toHaveTextContent("1 session runs in this project.");
    expect(section).not.toHaveTextContent("background task");
    cleanup();
    const none = await show(one, { max: 10, showCompleted: false }, null);
    expect(none.section).not.toHaveTextContent("background task");
  });

  it("finished sessions are counted apart from the running ones the header counts", async () => {
    const { section } = await show(RUNNING, { max: 10, showCompleted: true });
    expect(names(section)).toEqual(["here", "old job"]);
    expect(header(section)).toBe("1");
    expect(section).toHaveTextContent("1 session runs in this project, 1 finished");
  });

  it("the header and the list stay equal when the list is capped: the rest is said", async () => {
    const many: AgentsList = {
      kind: "sessions",
      sessions: Array.from({ length: 4 }, (_, i) =>
        S({ sessionId: `s${i}`, name: `n${i}`, projects: ["p1"] }),
      ),
    };
    const { section } = await show(many, { max: 2, showCompleted: false });
    expect(header(section)).toBe("4");
    expect(names(section)).toEqual(["n0", "n1"]);
    expect(section).toHaveTextContent("2 more not shown");
  });

  it("offers no Show output and no Attach (removed by the user's request)", async () => {
    const { section } = await show(REPORT);
    expect(within(section).queryByRole("button", { name: "Show output" })).toBeNull();
    expect(within(section).queryByRole("button", { name: "Attach" })).toBeNull();
  });
});
