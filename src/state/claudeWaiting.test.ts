// T-INV-19 (WB-01, WB-08) — Claude Code asking / waiting in a background project: state → marker, statusbar words,
// the notification's rate limit.
import { describe, expect, it, vi } from "vitest";
import type { ClaudeStatus } from "../ipc/types";
import { FakeBackend } from "../test/fixtures";
import {
  backgroundWaiting,
  createClaudeWaiting,
  createWaitingNotifier,
  linkClaudeWaiting,
  markerLabel,
  markerOf,
  NOTIFY_GAP_MS,
  waitingKind,
  waitingStatusText,
} from "./claudeWaiting";
import { createProjectStore } from "./projectStore";

const hook = (over: Partial<ClaudeStatus> = {}): ClaudeStatus => ({
  state: "idle",
  event: "Stop",
  detail: null,
  sessionId: "s",
  backgroundTasks: null,
  at: 1,
  usage: null,
  ...over,
});

describe("waitingKind", () => {
  it("asking for a dialog, waiting for a finished turn, nothing else", () => {
    expect(waitingKind(hook({ state: "asking", event: "PermissionRequest" }))).toBe("asking");
    expect(waitingKind(hook())).toBe("waiting");
    expect(waitingKind(hook({ event: "StopFailure" }))).toBe("waiting");
    expect(waitingKind(hook({ detail: "background" }))).toBe("waiting");
    // A session that has only just started is no news.
    expect(waitingKind(hook({ event: "SessionStart" }))).toBeNull();
    expect(waitingKind(hook({ state: "busy" }))).toBeNull();
    expect(waitingKind(hook({ state: "ended" }))).toBeNull();
    expect(waitingKind(hook({ state: "unknown" }))).toBeNull();
    expect(waitingKind(null)).toBeNull();
  });
});

describe("claude waiting store", () => {
  const setup = (active: string | null = null) => {
    const episodes: [string, string][] = [];
    let t = 0;
    const w = createClaudeWaiting({
      isActive: (id) => id === active,
      onEpisode: (id, kind) => episodes.push([id, kind]),
      now: () => ++t,
    });
    return { w, s: () => w.getState(), episodes };
  };

  it("marks a background project until it is seen; activating it clears the marker for that episode", () => {
    const { s, episodes } = setup();
    s().report("p1", hook({ state: "asking" }));
    expect(markerOf(s(), "p1", "p2")).toBe("asking");
    // The active project never shows the marker.
    expect(markerOf(s(), "p1", "p1")).toBeNull();
    s().seen("p1");
    expect(markerOf(s(), "p1", "p2")).toBeNull();
    // The same episode reported again stays seen, and is not a new episode.
    s().report("p1", hook({ state: "asking", event: "Notification", at: 2 }));
    expect(markerOf(s(), "p1", "p2")).toBeNull();
    expect(episodes).toEqual([["p1", "asking"]]);
  });

  it("clears when Claude Code goes on, and a new kind is a new episode", () => {
    const { s, episodes } = setup();
    s().report("p1", hook({ state: "asking" }));
    s().seen("p1");
    s().report("p1", hook());
    // Asking → waiting (it finished): a new, unseen episode.
    expect(markerOf(s(), "p1", null)).toBe("waiting");
    s().report("p1", hook({ state: "busy" }));
    expect(markerOf(s(), "p1", null)).toBeNull();
    expect(s().byProject.p1).toBeUndefined();
    s().report("p1", null);
    expect(episodes).toEqual([
      ["p1", "asking"],
      ["p1", "waiting"],
    ]);
  });

  it("an episode that starts in the active project is seen at once (but still offered for the notification)", () => {
    const { s, episodes } = setup("p1");
    s().report("p1", hook());
    expect(s().byProject.p1?.seen).toBe(true);
    expect(markerOf(s(), "p1", "p2")).toBeNull();
    expect(episodes).toEqual([["p1", "waiting"]]);
  });

  it("does not notify subscribers for repeated reports", () => {
    const { w, s } = setup();
    let n = 0;
    w.subscribe(() => n++);
    s().report("p1", hook({ state: "busy" }));
    s().report("p1", hook());
    s().report("p1", hook({ at: 5 }));
    s().seen("p1");
    s().seen("p1");
    s().forget("p2");
    expect(n).toBe(2);
  });
});

describe("linkClaudeWaiting", () => {
  it("activating a project sees its episode; closing it forgets it", async () => {
    const projects = createProjectStore(new FakeBackend());
    const w = createClaudeWaiting({ isActive: (id) => projects.getState().activeId === id });
    linkClaudeWaiting(w, projects);
    const p = () => projects.getState();
    const one = (await p().open("/one"))!;
    const two = (await p().open("/two"))!;
    expect(p().activeId).toBe(two);
    w.getState().report(one, hook({ state: "asking" }));
    expect(markerOf(w.getState(), one, p().activeId)).toBe("asking");
    p().activate(one);
    p().activate(two);
    expect(markerOf(w.getState(), one, p().activeId)).toBeNull();
    w.getState().report(two, hook());
    expect(w.getState().byProject[two]?.seen).toBe(true);
    await p().close(two);
    expect(w.getState().byProject[two]).toBeUndefined();
  });
});

describe("words", () => {
  const list = (s: Record<string, { kind: "asking" | "waiting"; since: number }>) =>
    Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { ...v, seen: false }]));

  it("the statusbar names background projects, asking first, then oldest first", () => {
    const projects = [
      { id: "a", name: "alpha" },
      { id: "b", name: "beta" },
      { id: "c", name: "gamma" },
      { id: "d", name: "delta" },
    ];
    const byProject = list({
      a: { kind: "waiting", since: 1 },
      b: { kind: "asking", since: 3 },
      c: { kind: "waiting", since: 2 },
      d: { kind: "asking", since: 4 },
    });
    const bg = backgroundWaiting({ byProject }, projects, "d");
    expect(bg.map((w) => [w.project.id, w.kind])).toEqual([
      ["b", "asking"],
      ["a", "waiting"],
      ["c", "waiting"],
    ]);
    const named = bg.map((w) => ({ name: w.project.name, kind: w.kind }));
    expect(waitingStatusText(named)).toBe("Claude: asking in beta · waiting in alpha · +1 more");
    expect(waitingStatusText(named.slice(0, 1))).toBe("Claude: asking in beta");
    expect(waitingStatusText([])).toBeNull();
  });

  it("the tab marker's accessible name says what and where", () => {
    expect(markerLabel("asking", "kodare")).toBe("Claude Code is asking you in kodare");
    expect(markerLabel("waiting", "kodare")).toBe("Claude Code is waiting for you in kodare");
  });
});

describe("createWaitingNotifier", () => {
  it("sends only when the setting is on, at most once per project per gap", () => {
    let on = false;
    let t = 0;
    const send = vi.fn();
    const notify = createWaitingNotifier({ enabled: () => on, send, now: () => t });
    notify("p1", "asking");
    expect(send).not.toHaveBeenCalled();
    on = true;
    notify("p1", "asking");
    notify("p2", "waiting");
    t = NOTIFY_GAP_MS - 1;
    notify("p1", "waiting");
    expect(send.mock.calls).toEqual([
      ["p1", "asking"],
      ["p2", "waiting"],
    ]);
    t = NOTIFY_GAP_MS;
    notify("p1", "waiting");
    expect(send).toHaveBeenLastCalledWith("p1", "waiting");
  });
});
