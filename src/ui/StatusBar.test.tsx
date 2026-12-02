// T-M9-05 — the statusbar (AC-M9-14, AC-M9-15).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentsList, ClaudeStatus, GitStatus, RepoStatus, UsageSnapshot } from "../ipc/types";
import { createSource } from "../state/sources";
import { clockText, gitExtras, StatusBar, USAGE_FULL, USAGE_NEAR, usageText } from "./StatusBar";
import { fieldsToDrop, fitStatusbar } from "./statusbarFit";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 27, 9, 41, 30));
});
afterEach(() => {
  vi.useRealTimers();
});

const repo = (patch: Partial<RepoStatus> = {}): GitStatus => ({
  kind: "repository",
  branch: "main",
  head: "abc1234",
  upstream: null,
  ahead: null,
  behind: null,
  staged: 0,
  unstaged: 0,
  untracked: 0,
  conflicted: 0,
  paths: [],
  more: 0,
  lastCommit: null,
  operation: null,
  unpushed: [],
  stashes: [],
  moreStashes: false,
  slow: false,
  untrackedSkipped: false,
  ...patch,
});

describe("StatusBar", () => {
  it("shows the time and updates it at minute boundaries with one timer", async () => {
    render(<StatusBar git={null} />);
    const bar = screen.getByRole("contentinfo", { name: "Status bar" });
    // Its fields can be selected and copied (T-INV-13, WB-37).
    expect(bar).toHaveClass("selectable");
    const clock = bar.querySelector("time")!;
    expect(clock).toHaveTextContent("09:41");
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(clock).toHaveTextContent("09:41");
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(clock).toHaveTextContent("09:42");
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(clock).toHaveTextContent("09:43");
    expect(vi.getTimerCount()).toBe(1);
    expect(clockText(new Date(2026, 0, 1, 7, 5))).toBe("07:05");
  });

  it("shows the branch and clean / dirty from the shared source; a widget showing it too adds no call (AC-M9-15)", async () => {
    let status = repo();
    const fetch = vi.fn(async () => status);
    const git = createSource<GitStatus>({ fetch, interval: null });
    const widget = git.show(); // the Git widget, expanded
    const { rerender } = render(<StatusBar git={git} />);
    await act(async () => undefined);
    expect(fetch).toHaveBeenCalledTimes(1);
    const bar = screen.getByRole("contentinfo");
    expect(bar).toHaveTextContent("main ✓");
    expect(bar).toHaveTextContent(", clean");
    status = repo({ branch: null, unstaged: 2 });
    await act(async () => git.trigger());
    expect(bar).toHaveTextContent("detached abc1234 ●");
    expect(bar).toHaveTextContent(", uncommitted changes");
    expect(fetch).toHaveBeenCalledTimes(2);
    widget();
    // Another project: its source; a project that is not a repository shows no Git field.
    const other = createSource<GitStatus>({
      fetch: async () => ({ kind: "notRepository" }),
      interval: null,
    });
    rerender(<StatusBar git={other} />);
    await act(async () => undefined);
    expect(bar).not.toHaveTextContent("⎇");
    rerender(<StatusBar git={null} />);
    expect(bar).not.toHaveTextContent("⎇");
  });

  it("a Git failure without data is N/A; after data it stays, marked stale (REQ-SB-03)", async () => {
    let fail = true;
    const git = createSource<GitStatus>({
      fetch: async () => {
        if (fail) throw new Error("git timed out");
        return repo();
      },
      interval: null,
    });
    render(<StatusBar git={git} />);
    await act(async () => undefined);
    expect(screen.getByRole("contentinfo")).toHaveTextContent("Git N/A");
    fail = false;
    await act(async () => git.trigger());
    fail = true;
    await act(async () => git.trigger());
    expect(screen.getByRole("contentinfo")).toHaveTextContent("main ✓");
    expect(
      screen.getByRole("contentinfo").querySelector(".statusbar__field--stale"),
    ).not.toBeNull();
  });
});

describe("StatusBar Claude field (T-M10-06, AC-M10-08)", () => {
  const session = (patch: object) => ({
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
    projects: ["p1"],
    canonicalCwd: null,
    ...patch,
  });
  const show = async (list: AgentsList | Error, hook: ClaudeStatus | null = null) => {
    const agents = createSource<AgentsList>({
      fetch: async () => {
        if (list instanceof Error) throw list;
        return list;
      },
      interval: null,
    });
    render(<StatusBar git={null} agents={agents} projectId="p1" claudeHook={hook} />);
    await act(async () => undefined);
    return screen.getByRole("contentinfo");
  };
  const hook = (state: ClaudeStatus["state"], event: string | null = "Stop"): ClaudeStatus => ({
    state,
    event,
    detail: null,
    sessionId: "own-1",
    backgroundTasks: null,
    at: 1,
    usage: null,
  });

  it("the Claude terminal's session counts as its hooks say (T-INV-53, WB-11)", async () => {
    // The CLI (polled every 15–60 s) still says busy; the hooks say Claude Code finished and waits.
    const list: AgentsList = {
      kind: "sessions",
      sessions: [session({ sessionId: "own-1", status: "busy" }), session({ state: "working" })],
    };
    expect(await show(list, hook("idle"))).toHaveTextContent("Claude: 1 busy · 1 waiting");
    cleanup();
    expect(await show(list, hook("asking", "Notification"))).toHaveTextContent(
      "Claude: 1 busy · 1 waiting",
    );
    cleanup();
    // Not listed yet (a fresh start between two polls): the field is there from the hooks alone.
    expect(await show({ kind: "sessions", sessions: [] }, hook("busy"))).toHaveTextContent(
      "Claude: 1 busy",
    );
    cleanup();
    // Hooks of a Claude Code that ended say nothing.
    expect(await show({ kind: "sessions", sessions: [] }, hook("ended"))).not.toHaveTextContent(
      "Claude",
    );
  });

  it("counts the active project's busy and waiting sessions", async () => {
    const bar = await show({
      kind: "sessions",
      sessions: [
        session({ status: "busy" }),
        session({ state: "working" }),
        session({ status: "idle", waitingFor: "permission" }),
        session({ status: "busy", projects: ["p2"] }),
        session({ state: "done" }),
      ],
    });
    expect(bar).toHaveTextContent("Claude: 2 busy · 1 waiting");
  });

  it("no field while the project has no session (J14); – while its sessions are neither busy nor waiting", async () => {
    expect(await show({ kind: "sessions", sessions: [] })).not.toHaveTextContent("Claude");
    cleanup();
    expect(
      await show({ kind: "sessions", sessions: [session({ status: "busy", projects: ["p2"] })] }),
    ).not.toHaveTextContent("Claude");
    cleanup();
    expect(
      await show({ kind: "sessions", sessions: [session({ status: "idle" })] }),
    ).toHaveTextContent("Claude: –");
  });

  it("N/A without the CLI", async () => {
    expect(await show({ kind: "cliMissing" })).toHaveTextContent("Claude: N/A");
  });

  it("N/A on a failure", async () => {
    expect(await show(new Error("timeout"))).toHaveTextContent("Claude: N/A");
  });
});

describe("Claude usage (T-M13-03, AC-M13-04)", () => {
  const now = new Date(2026, 10, 27, 9, 41, 30);
  const snap = (over: Partial<UsageSnapshot> = {}): UsageSnapshot => ({
    capturedAt: now.getTime() - 5 * 60_000,
    sessionId: "s",
    fiveHour: { usedPercentage: 23.4, resetsAt: now.getTime() / 1000 + 3600 },
    sevenDay: { usedPercentage: 41, resetsAt: now.getTime() / 1000 + 86_400 * 3 },
    model: null,
    effort: null,
    contextUsed: null,
    ...over,
  });

  it("says 5h N% · 7d M% with the age and reset times on hover", () => {
    const u = usageText(snap(), now)!;
    expect(u.text).toBe("5h 23% · 7d 41%");
    expect(u.stale).toBe(false);
    expect(u.title).toContain("5 min ago");
    // H7 (T-HOOK-02): the limits are the account's, never presented as this project's.
    expect(u.title).toContain("account-wide");
    expect(u.title).toContain("5-hour window resets 10:41");
    expect(u.title).toContain("7-day window resets");
  });

  it("is stale once the 5-hour window it reports has reset; N/A without a snapshot", () => {
    const old = snap({
      capturedAt: now.getTime() - 6 * 3600_000,
      fiveHour: { usedPercentage: 90, resetsAt: now.getTime() / 1000 - 600 },
    });
    expect(usageText(old, now)!.stale).toBe(true);
    expect(usageText(null, now)).toBeNull();
    expect(usageText(snap({ fiveHour: null, sevenDay: null }), now)).toBeNull();
    expect(usageText(snap({ sevenDay: null }), now)!.text).toBe("5h 23%");
  });

  it("each window is stale on its own; far reset dates and long ages read clearly (F-M13-R-10)", () => {
    const sevenOnly = snap({
      capturedAt: now.getTime() - 90 * 60_000,
      fiveHour: null,
      sevenDay: { usedPercentage: 50, resetsAt: now.getTime() / 1000 - 60 },
    });
    const u = usageText(sevenOnly, now)!;
    expect(u.stale).toBe(true);
    expect(u.title).toContain("The 7-day window has reset since");
    expect(u.title).toContain("1 h 30 min ago");
    const far = usageText(
      snap({ sevenDay: { usedPercentage: 1, resetsAt: now.getTime() / 1000 + 86_400 * 6.5 } }),
      now,
    )!;
    expect(far.title).toMatch(/7-day window resets (\d+ \S+|\S+ \d+) \d\d:\d\d/);
  });

  it("the field shows the snapshot or N/A", async () => {
    const source = createSource<UsageSnapshot | null>({ fetch: async () => null, interval: null });
    render(<StatusBar git={null} usage={source} />);
    await act(async () => undefined);
    expect(screen.getByText("Usage N/A")).toBeTruthy();
    act(() => source.store.setState({ data: snap(), updatedAt: 1, error: null, loading: false }));
    expect(screen.getByText("5h 23% · 7d 41%")).toBeTruthy();
  });
});

describe("Kodare's version at the far right (T-UI-02, T-UI-03)", () => {
  const build = {
    version: "26.4.307",
    display: "26.4.0307",
    build: 307,
    release: true,
    commit: "abc1234",
    dirty: false,
    date: "2026-11-28T14:03:12.000Z",
  };

  it("shows the version YY.Q.BBBB last, the details in the tooltip", () => {
    render(<StatusBar git={null} build={build} />);
    const bar = screen.getByRole("contentinfo", { name: "Status bar" });
    const field = bar.lastElementChild!;
    expect(field).toHaveTextContent(/^v26\.4\.0307$/);
    expect(field.getAttribute("title")).toBe(
      "Kodare 26.4.0307 (package 26.4.307)\nBuild 0307\nCommit abc1234\nBuilt 2026-11-28 14:03 UTC",
    );
    // After the clock; the spacer that keeps the fields centred is hidden from assistive technology.
    expect(field.previousElementSibling?.tagName).toBe("TIME");
    expect(bar.firstElementChild).toHaveAttribute("aria-hidden", "true");
  });

  it("a development build is marked -dev, a dirty tree -dirty", () => {
    render(<StatusBar git={null} build={{ ...build, release: false, dirty: true }} />);
    const field = screen.getByRole("contentinfo").lastElementChild!;
    expect(field).toHaveTextContent(/^v26\.4\.0307-dev$/);
    expect(field.getAttribute("title")).toContain("Development build (build 0307)");
    expect(field.getAttribute("title")).toContain("Commit abc1234-dirty");
  });

  it("shows the build fixed at build time by default", () => {
    render(<StatusBar git={null} />);
    expect(screen.getByRole("contentinfo").lastElementChild).toHaveTextContent(
      `v${__APP_BUILD__.display}`,
    );
  });
});

describe("fields as buttons (T-INV-51, D-196; WA-14, WB-30)", () => {
  const gitSource = (status: GitStatus) =>
    createSource<GitStatus>({ fetch: async () => status, interval: null });

  it("the Git field opens the Git widget: Enter / Space move the focus there, a click does not", async () => {
    const showGit = vi.fn((_keyboard: boolean) => undefined);
    render(<StatusBar git={gitSource(repo({ unstaged: 2, staged: 1 }))} actions={{ showGit }} />);
    await act(async () => undefined);
    const button = screen.getByRole("button", { name: /^Git: main, uncommitted changes$/ });
    // The details are its accessible description (and the tooltip), not only a hover.
    expect(button).toHaveAccessibleDescription("main: uncommitted changes (1 staged, 2 changed)");
    expect(button).toHaveAttribute("title", "main: uncommitted changes (1 staged, 2 changed)");
    fireEvent.click(button); // detail 0: Enter / Space
    expect(showGit).toHaveBeenLastCalledWith(true);
    fireEvent.click(button, { detail: 1 }); // a pointer click
    expect(showGit).toHaveBeenLastCalledWith(false);
  });

  it("without an action a field is text, not a button", async () => {
    render(<StatusBar git={gitSource(repo())} />);
    await act(async () => undefined);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("contentinfo")).toHaveTextContent("main ✓");
  });

  it("the Git field says ahead / behind and an operation in progress (WA-14)", async () => {
    render(
      <StatusBar
        git={gitSource(
          repo({
            upstream: "origin/main",
            ahead: 2,
            behind: 0,
            operation: "rebase",
            conflicted: 1,
          }),
        )}
        actions={{ showGit: vi.fn() }}
      />,
    );
    await act(async () => undefined);
    const button = screen.getByRole("button", { name: /^Git: main/ });
    expect(button).toHaveTextContent("main ↑2 · rebasing ●");
    expect(button).toHaveAccessibleDescription(
      "main: uncommitted changes (1 conflicted)\n2 ahead, 0 behind origin/main\nA rebase is in progress",
    );
    // In sync with the upstream: no arrows.
    const synced = repo({ upstream: "origin/main", ahead: 0, behind: 0 }) as RepoStatus;
    expect(gitExtras(synced)).toEqual({ sync: null, operation: null });
  });

  it("the Claude field opens the Agents widget, the usage field Settings › Claude usage", async () => {
    const showAgents = vi.fn();
    const showUsage = vi.fn();
    const agents = createSource<AgentsList>({
      fetch: async () => ({
        kind: "sessions",
        sessions: [
          {
            id: null,
            sessionId: null,
            pid: null,
            cwd: null,
            kind: null,
            startedAt: null,
            name: null,
            state: null,
            status: "busy",
            waitingFor: null,
            projects: ["p1"],
            canonicalCwd: null,
          },
        ],
      }),
      interval: null,
    });
    const usage = createSource<UsageSnapshot | null>({ fetch: async () => null, interval: null });
    render(
      <StatusBar
        git={null}
        agents={agents}
        projectId="p1"
        usage={usage}
        actions={{ showAgents, showUsage }}
      />,
    );
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Claude: 1 busy" }), { detail: 1 });
    expect(showAgents).toHaveBeenCalledWith(false);
    const usageButton = screen.getByRole("button", { name: "Usage N/A" });
    expect(usageButton).toHaveAccessibleDescription(/Install the usage hook in Settings/);
    fireEvent.click(usageButton);
    expect(showUsage).toHaveBeenCalledWith(true);
  });

  it("“Claude: asking in …” makes that project the active one", () => {
    const showProject = vi.fn();
    render(
      <StatusBar
        git={null}
        claudeWaiting={[
          { id: "p2", name: "two", kind: "asking" },
          { id: "p3", name: "three", kind: "waiting" },
        ]}
        actions={{ showProject }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Claude: asking in two · waiting in three" }),
    );
    expect(showProject).toHaveBeenCalledWith("p2");
  });

  it("a drag that selects a field's text does not activate it (T-INV-13)", async () => {
    const showGit = vi.fn();
    render(<StatusBar git={gitSource(repo())} actions={{ showGit }} />);
    await act(async () => undefined);
    const button = screen.getByRole("button", { name: /^Git: main/ });
    const range = document.createRange();
    range.selectNodeContents(button);
    window.getSelection()!.addRange(range);
    fireEvent.click(button, { detail: 1 });
    expect(showGit).not.toHaveBeenCalled();
    window.getSelection()!.removeAllRanges();
  });
});

describe("usage near a limit and outdated (T-INV-51, WB-31)", () => {
  const now = new Date(2026, 10, 27, 9, 41, 30);
  const snap = (five: number, seven: number, fiveReset = 3600): UsageSnapshot => ({
    capturedAt: now.getTime() - 5 * 60_000,
    sessionId: "s",
    fiveHour: { usedPercentage: five, resetsAt: now.getTime() / 1000 + fiveReset },
    sevenDay: { usedPercentage: seven, resetsAt: now.getTime() / 1000 + 86_400 * 3 },
    model: null,
    effort: null,
    contextUsed: null,
  });

  it("is near from 80 %, at the limit from 95 %; the hover names the window", () => {
    expect(usageText(snap(79.4, 50), now)!.level).toBe("ok");
    const near = usageText(snap(20, USAGE_NEAR), now)!;
    expect(near.level).toBe("near");
    expect(near.title).toContain("Near the 7-day limit: 80% used");
    const full = usageText(snap(USAGE_FULL + 1, 85), now)!;
    expect(full.level).toBe("full");
    expect(full.title).toContain("At the 5-hour limit: 96% used");
  });

  it("an outdated window is marked (old) in the text and does not count towards the limit", () => {
    const old = usageText(
      { ...snap(97, 30, -600), capturedAt: now.getTime() - 6 * 3600_000 },
      now,
    )!;
    expect(old.text).toBe("5h 97% (old) · 7d 30%");
    expect(old.stale).toBe(true);
    expect(old.level).toBe("ok");
  });

  it("the field shows the tone and a ⚠ mark that is not read out", () => {
    const source = createSource<UsageSnapshot | null>({ fetch: async () => null, interval: null });
    render(<StatusBar git={null} usage={source} actions={{ showUsage: vi.fn() }} />);
    act(() =>
      source.store.setState({ data: snap(90, 10), updatedAt: 1, error: null, loading: false }),
    );
    const button = screen.getByRole("button", { name: "5h 90% · 7d 10%" });
    expect(button).toHaveClass("statusbar__usage--near");
    expect(button).toHaveTextContent("⚠");
    act(() =>
      source.store.setState({ data: snap(99, 10), updatedAt: 2, error: null, loading: false }),
    );
    expect(screen.getByRole("button", { name: "5h 99% · 7d 10%" })).toHaveClass(
      "statusbar__usage--full",
    );
  });
});

describe("narrow windows (T-INV-51, WB-32)", () => {
  it("drops the version, then the clock, the usage and the Claude sessions until the rest fits", () => {
    const widths = { build: 160, git: 120, agents: 90, usage: 110, clock: 50 };
    expect(fieldsToDrop(1000, widths)).toEqual([]);
    expect(fieldsToDrop(530, widths)).toEqual([]);
    expect(fieldsToDrop(529, widths)).toEqual(["build"]);
    expect(fieldsToDrop(320, widths)).toEqual(["build", "clock"]);
    expect(fieldsToDrop(250, widths)).toEqual(["build", "clock", "usage"]);
    // Git stays even when it alone is too wide (it shortens with an ellipsis).
    expect(fieldsToDrop(60, widths)).toEqual(["build", "clock", "usage", "agents"]);
    // A field that is not there is not dropped.
    expect(fieldsToDrop(150, { build: 160, git: 120, clock: 50 })).toEqual(["build", "clock"]);
  });

  it("measures the bar and hides the dropped fields; wider again, they come back", () => {
    render(<StatusBar git={null} claudeWaiting={[{ name: "two", kind: "asking" }]} />);
    const bar = screen.getByRole("contentinfo");
    const size = (el: Element, w: number) => {
      Object.defineProperty(el, "scrollWidth", { configurable: true, value: w });
      Object.defineProperty(el, "offsetWidth", { configurable: true, value: w });
      Object.defineProperty(el, "clientWidth", { configurable: true, value: w });
    };
    const clock = bar.querySelector("time")!;
    const version = bar.querySelector(".statusbar__build")!;
    size(clock, 50);
    // The version grows into the free space (`flex: 1`); only its text counts (TASK-000048).
    size(version, 500);
    size(version.querySelector("[data-fit-content]")!, 80);
    size(bar.querySelector(".statusbar__claude-waiting")!, 140);
    size(bar, 300);
    fitStatusbar(bar);
    // 140 + 50 + 2 × 80 > 300: the version (and its mirror) go; 140 + 50 fits.
    expect(version).toHaveAttribute("data-dropped");
    expect(bar.querySelector(".statusbar__spacer")).toHaveAttribute("data-dropped");
    expect(clock).not.toHaveAttribute("data-dropped");
    size(bar, 150);
    fitStatusbar(bar);
    expect(clock).toHaveAttribute("data-dropped");
    expect(bar.querySelector(".statusbar__claude-waiting")).not.toHaveAttribute("data-dropped");
    size(bar, 400);
    fitStatusbar(bar);
    expect(bar.querySelectorAll("[data-dropped]")).toHaveLength(0);
  });

  it("keeps the version in a wide bar although it has grown into the free space (TASK-000048)", () => {
    render(<StatusBar git={null} claudeWaiting={[{ name: "two", kind: "asking" }]} />);
    const bar = screen.getByRole("contentinfo");
    const size = (el: Element, w: number) => {
      for (const prop of ["scrollWidth", "offsetWidth", "clientWidth"])
        Object.defineProperty(el, prop, { configurable: true, value: w });
    };
    const version = bar.querySelector(".statusbar__build")!;
    size(bar.querySelector("time")!, 53);
    size(bar.querySelector(".statusbar__claude-waiting")!, 140);
    // As measured in WebKit: a 1400 px bar, the version grown to 536 px, its text 110 px.
    size(bar.querySelector(".statusbar__spacer")!, 522);
    size(version, 536);
    size(version.querySelector("[data-fit-content]")!, 110);
    size(bar, 1400);
    fitStatusbar(bar);
    expect(bar.querySelectorAll("[data-dropped]")).toHaveLength(0);
  });
});
