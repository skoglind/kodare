// T-M10-03 — the Agents widget (AC-M10-05); T-CHG-19 — its count, and no Show output / Attach; T-INV-53 — the
// Claude terminal's own session, row order and chips, clipboard actions, Open Settings.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AgentSession, AgentsList, ClaudeStatus, EffectiveSettings } from "../../ipc/types";
import { createClaudeHooks } from "../../state/claudeHooks";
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
  canonicalCwd: null,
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
  extra: {
    copy?: (text: string) => Promise<void>;
    notify?: (text: string, level?: string) => void;
    openSettings?: (projectId: string, keyboard: boolean) => void;
    /** The `--all` fetch (default: `withDone`). */
    allFetch?: () => Promise<AgentsList>;
  } = {},
) {
  const hooks = createClaudeHooks();
  hooks.getState().report("p1", hook);
  const { allFetch, ...widgetExtra } = extra;
  const all = vi.fn(allFetch ?? (async () => withDone));
  const live = vi.fn(async () => running);
  const sources = [
    createSource<AgentsList>({ fetch: live, interval: null }),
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
            hooks,
            settings,
            ...widgetExtra,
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
  return { all, live, settings, hooks, section: screen.getByRole("region", { name: /Agents/ }) };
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
    expect(within(section).queryByRole("button", { name: "Open Settings" })).toBeNull();
    expect(shownCwd("/p/proj", "/p/proj")).toBe(".");
    expect(shownCwd("/p/projx", "/p/proj")).toBe("/p/projx");
  });

  it("the relative folder comes from the canonical folder the backend matched (F-M10-A-04)", async () => {
    // Reached through a link: the CLI's `cwd` is not under the canonical root, the matched folder is.
    expect(shownCwd("/link/to/proj/src", "/p/proj", "/p/proj/src")).toBe("src");
    expect(shownCwd("/link/to/proj", "/p/proj", "/p/proj")).toBe(".");
    // Outside the project: as the CLI reported it.
    expect(shownCwd("/link/elsewhere", "/p/proj", "/q/elsewhere")).toBe("/link/elsewhere");
    expect(shownCwd("/p/proj-other", "/p/proj", "/p/proj-other")).toBe("/p/proj-other");
    // A project at `/`.
    expect(shownCwd("/home/u", "/", "/home/u")).toBe("home/u");
    const { section } = await show({
      kind: "sessions",
      sessions: [
        S({
          sessionId: "61e78387-fb36-4009",
          name: "linked",
          cwd: "/link/to/proj/src/ui",
          canonicalCwd: "/p/proj/src/ui",
          kind: "interactive",
          status: "busy",
          projects: ["p1"],
        }),
      ],
    });
    const row = within(section).getByRole("listitem");
    expect(row).toHaveTextContent("src/ui · interactive");
    expect(row).not.toHaveTextContent("/link/to");
  });
});

describe("finished sessions' list: failures and Refresh (F-M10-R-05, REQ-WS-03)", () => {
  const ON = { max: 10, showCompleted: true };
  const refresh = (section: HTMLElement) =>
    act(async () => {
      fireEvent.click(within(section).getByRole("button", { name: "Refresh Agents" }));
    });

  it("a failed --all list is said; the running sessions are shown, with no finished count", async () => {
    const { section } = await show(RUNNING, ON, null, WITH_DONE, {
      allFetch: () => Promise.reject(new Error("unknown option --all")),
    });
    expect(within(section).getByRole("alert")).toHaveTextContent(
      "Could not list the finished sessions: unknown option --all. Showing the running ones.",
    );
    expect(names(section)).toEqual(["here"]);
    expect(section).toHaveTextContent("1 session runs in this project (");
    expect(section).not.toHaveTextContent(/\d finished/);
  });

  it("a failed refresh of the --all list keeps its sessions, marked stale with their age", async () => {
    let fail = false;
    const { section } = await show(RUNNING, ON, null, WITH_DONE, {
      allFetch: async () => {
        if (fail) throw new Error("timed out");
        return WITH_DONE;
      },
    });
    expect(names(section)).toEqual(["here", "old job"]);
    expect(section).not.toHaveTextContent("Could not");
    fail = true;
    await refresh(section);
    expect(names(section)).toEqual(["here", "old job"]);
    expect(section).toHaveTextContent(
      "Could not refresh the finished sessions: timed out. Showing what was read just now.",
    );
    fail = false;
    await refresh(section);
    expect(section).not.toHaveTextContent("Could not");
  });

  it("the header's Refresh asks the --all list again while it is shown, and only then", async () => {
    const on = await show(RUNNING, ON);
    expect(on.live).toHaveBeenCalledTimes(1);
    expect(on.all).toHaveBeenCalledTimes(1);
    await refresh(on.section);
    expect(on.live).toHaveBeenCalledTimes(2);
    expect(on.all).toHaveBeenCalledTimes(2);
    cleanup();
    const off = await show(RUNNING, { max: 10, showCompleted: false });
    await refresh(off.section);
    expect(off.live).toHaveBeenCalledTimes(2);
    expect(off.all).not.toHaveBeenCalled();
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
    const line = section.querySelector(".agents__tasks")!;
    expect(line).toHaveTextContent("Claude terminal: 10 background tasks at its last turn's end");
    // One line; the explanation is its tooltip and, hidden, its screen-reader text.
    expect(line.getAttribute("title")).toContain("not sessions of their own");
    expect(line.querySelector(".visually-hidden")).toHaveTextContent("not sessions of their own");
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

describe("this project's Claude terminal, order, chips (T-INV-53; WB-11, WB-13)", () => {
  const hook = (
    state: ClaudeStatus["state"],
    sessionId: string | null = "own-1",
    event: string | null = "Stop",
  ): ClaudeStatus => ({
    state,
    event,
    detail: null,
    sessionId,
    backgroundTasks: null,
    at: 1,
    usage: null,
  });
  const LIST: AgentsList = {
    kind: "sessions",
    sessions: [
      S({
        sessionId: "bg-1",
        id: "job1",
        name: "job",
        kind: "background",
        state: "working",
        projects: ["p1"],
      }),
      S({
        sessionId: "idle-1",
        name: "quiet",
        kind: "interactive",
        status: "idle",
        projects: ["p1"],
      }),
      S({
        sessionId: "own-1",
        name: "main",
        kind: "interactive",
        status: "busy",
        projects: ["p1"],
      }),
    ],
  };
  const header = (section: HTMLElement) =>
    section.querySelector(".widget__count")?.textContent ?? null;
  const row = (section: HTMLElement, name: string) =>
    within(section)
      .getAllByRole("listitem")
      .find((li) => li.querySelector(".agents__name")!.textContent === name)!;

  it("the hooks' session is marked and shows the hooks' state; it needs you, so it comes first", async () => {
    const { section } = await show(LIST, undefined, hook("asking", "own-1", "Notification"));
    expect(names(section)).toEqual(["main", "job", "quiet"]);
    const own = row(section, "main");
    expect(own).toHaveClass("agents__row--own");
    expect(own.querySelector(".agents__state")).toHaveTextContent("asking you");
    expect(own.querySelector(".agents__state")).toHaveClass("agents__state--asking");
    expect(own.querySelector(".agents__state")!.getAttribute("title")).toContain(
      "claude agents says busy",
    );
    expect(own).toHaveTextContent("this project's Claude terminal");
    expect(row(section, "job")).not.toHaveClass("agents__row--own");
    expect(row(section, "job").querySelector(".agents__state")).toHaveClass("agents__state--busy");
  });

  it("waiting sessions first, then busy, then the rest; the CLI's order within", async () => {
    const list: AgentsList = {
      kind: "sessions",
      sessions: [
        S({ sessionId: "a", name: "a", status: "idle", projects: ["p1"] }),
        S({ sessionId: "b", name: "b", status: "busy", projects: ["p1"] }),
        S({ sessionId: "c", name: "c", status: "waiting", projects: ["p1"] }),
        S({
          sessionId: "d",
          name: "d",
          state: "working",
          waitingFor: "permission",
          projects: ["p1"],
        }),
        S({ sessionId: "e", name: "e", state: "working", projects: ["p1"] }),
      ],
    };
    const { section } = await show(list);
    expect(names(section)).toEqual(["c", "d", "b", "e", "a"]);
    expect(row(section, "d").querySelector(".agents__state")).toHaveTextContent(
      "working (waiting for permission)",
    );
    // The order applies before the cap: a waiting session is never the one cut off.
    cleanup();
    const capped = await show(list, { max: 1, showCompleted: false });
    expect(names(capped.section)).toEqual(["c"]);
  });

  it("a Claude terminal the CLI has not listed yet is added from the hooks; the header and summary count it", async () => {
    const { section, hooks } = await show(
      { kind: "sessions", sessions: [] },
      undefined,
      hook("busy"),
    );
    expect(names(section)).toEqual(["Claude terminal"]);
    expect(section).toHaveTextContent("not listed by claude agents yet");
    expect(section).toHaveTextContent("1 session runs in this project");
    expect(header(section)).toBe("1");
    // The hooks say it ended (no status): the row and the count go at once, not at the next poll.
    act(() => hooks.getState().report("p1", null));
    expect(names(section)).toEqual([]);
    expect(header(section)).toBe("0");
  });

  it("the header follows the hooks without a poll; hooks without a session id or of an ended Claude add nothing", async () => {
    const { section, hooks } = await show(LIST);
    expect(header(section)).toBe("3");
    act(() => hooks.getState().report("p1", hook("busy", "new-1")));
    expect(header(section)).toBe("4");
    act(() => hooks.getState().report("p1", hook("busy", null)));
    expect(header(section)).toBe("3");
    act(() => hooks.getState().report("p1", hook("ended", "new-1")));
    expect(header(section)).toBe("3");
    expect(runningCount(LIST, "p1")).toBe(3);
  });

  it("idle just after the start is no news; idle after a turn waits for you", async () => {
    const { section, hooks } = await show(LIST, undefined, hook("idle", "own-1", "SessionStart"));
    expect(row(section, "main").querySelector(".agents__state")).toHaveTextContent("idle");
    act(() => hooks.getState().report("p1", hook("idle")));
    expect(row(section, "main").querySelector(".agents__state")).toHaveTextContent(
      "waiting for you",
    );
    expect(names(section)[0]).toBe("main");
  });

  it("finished sessions come last, marked finished; the own one is never finished while its hooks run", async () => {
    const withDone: AgentsList = {
      kind: "sessions",
      sessions: [
        S({ sessionId: "old", name: "old job", state: "done", projects: ["p1"] }),
        ...(LIST.kind === "sessions" ? LIST.sessions : []),
      ],
    };
    const { section } = await show(LIST, { max: 10, showCompleted: true }, hook("busy"), withDone);
    expect(names(section).at(-1)).toBe("old job");
    expect(row(section, "old job").querySelector(".agents__state")).toHaveClass(
      "agents__state--done",
    );
    expect(section).toHaveTextContent("3 sessions run in this project, 1 finished");
  });
});

describe("row menu: clipboard only (T-INV-53; WB-12, D-196)", () => {
  const LIST: AgentsList = {
    kind: "sessions",
    sessions: [
      S({ sessionId: "61e78387-fb36-4009", name: "main", status: "busy", projects: ["p1"] }),
      S({
        sessionId: "d8da2696-x",
        id: "d8da2696",
        name: "job",
        state: "working",
        projects: ["p1"],
      }),
    ],
  };
  const open = (section: HTMLElement, name: string) => {
    fireEvent.click(within(section).getByRole("button", { name: `Actions for ${name}` }), {
      detail: 1,
    });
    return screen.getByRole("menu", { name: `Actions for ${name}` });
  };

  it("no menu without a clipboard", async () => {
    const { section } = await show(LIST);
    expect(within(section).queryByRole("button", { name: /Actions for/ })).toBeNull();
  });

  it("copies the full session ID and the resume command; a background job also its job ID; nothing is typed", async () => {
    const copy = vi.fn(async (_text: string) => undefined);
    const notify = vi.fn();
    const { section } = await show(LIST, undefined, null, WITH_DONE, { copy, notify });
    let menu = open(section, "main");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((b) => b.textContent),
    ).toEqual(["Copy session ID", "Copy claude --resume command"]);
    await act(async () =>
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy session ID" })),
    );
    expect(copy).toHaveBeenLastCalledWith("61e78387-fb36-4009");
    expect(notify).toHaveBeenLastCalledWith("Copied the session ID.", "info");
    expect(screen.queryByRole("menu")).toBeNull();
    menu = open(section, "main");
    await act(async () =>
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy claude --resume command" })),
    );
    expect(copy).toHaveBeenLastCalledWith("claude --resume 61e78387-fb36-4009");
    menu = open(section, "job");
    await act(async () =>
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy job ID" })),
    );
    expect(copy).toHaveBeenLastCalledWith("d8da2696");
  });

  it("a failed copy is a warning; an id unsafe for a shell offers no resume command", async () => {
    const copy = vi.fn(async (_text: string) => Promise.reject(new Error("no clipboard")));
    const notify = vi.fn();
    const odd: AgentsList = {
      kind: "sessions",
      sessions: [S({ sessionId: "x; rm -rf ~", name: "odd", projects: ["p1"] })],
    };
    const { section } = await show(odd, undefined, null, WITH_DONE, { copy, notify });
    const menu = open(section, "odd");
    expect(
      within(menu).getByRole("menuitem", { name: "Copy claude --resume command" }),
    ).toBeDisabled();
    await act(async () =>
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy session ID" })),
    );
    expect(notify).toHaveBeenLastCalledWith("Could not copy the session ID: no clipboard");
  });

  it("right click, the Menu key and Shift+F10 open it; from the keyboard the focus comes back to the row's button", async () => {
    const copy = vi.fn(async (_text: string) => undefined);
    const { section } = await show(LIST, undefined, null, WITH_DONE, { copy });
    const first = within(section).getAllByRole("listitem")[0]!;
    fireEvent.contextMenu(first, { clientX: 10, clientY: 20 });
    expect(screen.getByRole("menu", { name: "Actions for main" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    const button = within(section).getByRole("button", { name: "Actions for main" });
    button.focus();
    fireEvent.keyDown(button, { key: "F10", shiftKey: true });
    expect(button).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(document.activeElement).toBe(button);
    fireEvent.keyDown(button, { key: "ContextMenu" });
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
});

describe("not found: Open Settings (T-INV-53, WB-13)", () => {
  it("opens Settings › Claude Code CLI; the keyboard moves the focus there", async () => {
    const openSettings = vi.fn();
    const { section } = await show({ kind: "cliMissing" }, undefined, null, WITH_DONE, {
      openSettings,
    });
    const button = within(section).getByRole("button", { name: "Open Settings" });
    fireEvent.click(button, { detail: 1 });
    expect(openSettings).toHaveBeenLastCalledWith("p1", false);
    fireEvent.click(button, { detail: 0 });
    expect(openSettings).toHaveBeenLastCalledWith("p1", true);
  });
});
