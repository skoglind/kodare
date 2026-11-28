// T-M9-05 — the statusbar (AC-M9-14, AC-M9-15).
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentsList, GitStatus, RepoStatus, UsageSnapshot } from "../ipc/types";
import { createSource } from "../state/sources";
import { clockText, StatusBar, usageText } from "./StatusBar";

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
  ...patch,
});

describe("StatusBar", () => {
  it("shows the time and updates it at minute boundaries with one timer", async () => {
    render(<StatusBar git={null} />);
    const clock = screen.getByRole("contentinfo", { name: "Status bar" }).querySelector("time")!;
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
    ...patch,
  });
  const show = async (list: AgentsList | Error) => {
    const agents = createSource<AgentsList>({
      fetch: async () => {
        if (list instanceof Error) throw list;
        return list;
      },
      interval: null,
    });
    render(<StatusBar git={null} agents={agents} projectId="p1" />);
    await act(async () => undefined);
    return screen.getByRole("contentinfo");
  };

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
