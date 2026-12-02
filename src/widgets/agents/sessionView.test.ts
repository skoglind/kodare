// T-INV-53 — a project's sessions with its Claude terminal's hook state laid over (WB-11, WB-13).
import { describe, expect, it } from "vitest";
import type { AgentSession, ClaudeStatus } from "../../ipc/types";
import { liveHook, sessionViews, shellSafeId, toneCounts } from "./sessionView";
import { copyChoices } from "./AgentsWidget";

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
  projects: ["p1"],
  canonicalCwd: null,
  ...patch,
});
const hook = (patch: Partial<ClaudeStatus> = {}): ClaudeStatus => ({
  state: "busy",
  event: "UserPromptSubmit",
  detail: null,
  sessionId: "own",
  backgroundTasks: null,
  at: 1,
  usage: null,
  ...patch,
});

describe("sessionViews", () => {
  it("speaks for a running Claude Code only: a session id and idle, busy or asking", () => {
    expect(liveHook(hook())).not.toBeNull();
    expect(liveHook(hook({ sessionId: null }))).toBeNull();
    expect(liveHook(hook({ state: "ended" }))).toBeNull();
    expect(liveHook(hook({ state: "unknown" }))).toBeNull();
    expect(liveHook(null)).toBeNull();
  });

  it("other projects' sessions are left out; the CLI's words are kept verbatim", () => {
    const views = sessionViews(
      [S({ status: "Thinking", name: "a" }), S({ name: "b", projects: ["p2"] })],
      "p1",
      null,
    );
    expect(views.map((v) => [v.session.name, v.state, v.tone])).toEqual([
      ["a", "Thinking", "other"],
    ]);
  });

  it("the own session is matched by session id, not by job id", () => {
    const views = sessionViews(
      [S({ id: "own", sessionId: "x", status: "busy" })],
      "p1",
      hook({ state: "asking" }),
    );
    // The job id is no session id: the hooks' session is added apart.
    expect(views.map((v) => [v.own, v.hookOnly, v.tone])).toEqual([
      [true, true, "asking"],
      [false, false, "busy"],
    ]);
  });

  it("an unknown hook state (after Esc) still marks the own row but keeps the CLI's state", () => {
    const [v] = sessionViews(
      [S({ sessionId: "own", status: "busy" })],
      "p1",
      hook({ state: "unknown" }),
    );
    expect(v).toMatchObject({ own: true, hookOnly: false, state: "busy", tone: "busy" });
  });

  it("counts for the statusbar: asking and waiting are waiting", () => {
    const views = sessionViews(
      [
        S({ sessionId: "own", status: "busy" }),
        S({ status: "busy" }),
        S({ status: "waiting" }),
        S({ status: "idle" }),
      ],
      "p1",
      hook({ state: "asking" }),
    );
    expect(toneCounts(views)).toEqual({ busy: 1, waiting: 2 });
  });
});

describe("copy choices (WB-12)", () => {
  it("session ID and resume command; a job ID only when it is another id", () => {
    expect(copyChoices(S({ sessionId: "abc-1" })).map((c) => [c.label, c.text])).toEqual([
      ["Copy session ID", "abc-1"],
      ["Copy claude --resume command", "claude --resume abc-1"],
    ]);
    expect(copyChoices(S({ sessionId: "abc-1", id: "j1" })).map((c) => c.text)).toEqual([
      "abc-1",
      "claude --resume abc-1",
      "j1",
    ]);
    expect(copyChoices(S({})).map((c) => c.text)).toEqual([null, null]);
  });

  it("only ids a shell takes as they are go into the command", () => {
    expect(shellSafeId("61e78387-fb36-4009-a1b2-0123456789ab")).toBe(true);
    expect(shellSafeId("a b")).toBe(false);
    expect(shellSafeId("$(x)")).toBe(false);
    expect(shellSafeId("")).toBe(false);
  });
});
