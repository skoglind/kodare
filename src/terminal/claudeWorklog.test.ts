import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  classifyInput,
  createClaudeWorklog,
  ENTER_DELAY_MS,
  SAVE_MAX_MS,
  SAVE_POLL_MS,
  SAVE_QUIET_MS,
  saveLine,
  sendable,
  showsQuestion,
  typeable,
  hookVerdict,
  TYPE_QUIET_MS,
  TYPE_WAIT_MAX_MS,
  type ClaudeWorklogDeps,
} from "./claudeWorklog";
import type { ClaudeState, ClaudeStatus } from "../ipc/types";

const DIR = "workspace/worklog";
/** The worklog of an AI workspace inside the project (the default). */
const INSIDE = { root: "project" as const, dir: DIR, promptDir: DIR };

function setup(over: Partial<ClaudeWorklogDeps> = {}) {
  let print = "a";
  let screen = "> ";
  let bracketed = false;
  const deps: ClaudeWorklogDeps = {
    worklog: () => INSIDE,
    fingerprint: vi.fn(async () => print),
    now: () => Date.now(),
    ...over,
  };
  const worklog = createClaudeWorklog(deps);
  const written: string[] = [];
  /** The backend's Claude-only write: refuses once Claude Code is gone (`pty_write_claude`). */
  let claudeGone = false;
  const write = vi.fn(async (d: string) => {
    if (claudeGone)
      throw new Error("Claude Code is no longer running in this terminal; nothing was typed");
    written.push(d);
  });
  const tracker = worklog.attach(
    "s1",
    "p1",
    write,
    () => screen,
    () => bracketed,
  );
  return {
    worklog,
    tracker,
    written,
    exitClaude: () => {
      claudeGone = true;
    },
    setBracketed: (b: boolean) => {
      bracketed = b;
    },
    setPrint: (p: string) => {
      print = p;
    },
    setScreen: (s: string) => {
      screen = s;
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("save before close (REQ-WLOG-04, AC-M4-23)", () => {
  it("is not needed when Claude Code does not run in the project's Claude terminal", async () => {
    const { worklog, tracker } = setup();
    tracker.status("shell");
    expect(await worklog.save(["p1"])).toBeNull();
    tracker.status("claude");
    expect(await worklog.save(["p2"])).toBeNull(); // another project closes
  });

  it("types the save line and is done when the worklog changed and the terminal was quiet 3 s", async () => {
    const { worklog, tracker, written, setPrint } = setup();
    tracker.status("claude");
    const save = (await worklog.save(["p1"]))!;
    expect(save.projectIds).toEqual(["p1"]);
    let done: unknown = false;
    void save.done.then((o) => (done = o));
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100 + ENTER_DELAY_MS);
    expect(written).toEqual([saveLine(DIR), "\r"]);
    await vi.advanceTimersByTimeAsync(SAVE_QUIET_MS * 2);
    expect(done).toBe(false); // quiet, but nothing written yet
    tracker.output();
    setPrint("b");
    await vi.advanceTimersByTimeAsync(SAVE_QUIET_MS - SAVE_POLL_MS);
    expect(done).toBe(false); // changed, not quiet long enough
    await vi.advanceTimersByTimeAsync(SAVE_POLL_MS * 2);
    expect(done).toEqual([{ projectId: "p1", state: "saved" }]);
  });

  it("waits on an outside AI workspace's worklog under its own root, naming it absolutely (T-M5-06)", async () => {
    const outside = {
      root: "aiWorkspace" as const,
      dir: "worklog",
      promptDir: "/home/u/ai/p/worklog",
    };
    const fingerprint = vi.fn(async () => "a");
    const { worklog, tracker, written } = setup({ worklog: () => outside, fingerprint });
    tracker.status("claude");
    const save = (await worklog.save(["p1"]))!;
    let done: unknown = false;
    void save.done.then((o) => (done = o));
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100 + ENTER_DELAY_MS);
    expect(written).toEqual([saveLine("/home/u/ai/p/worklog"), "\r"]);
    expect(written[0]).toContain("bring /home/u/ai/p/worklog/worklog.md up to date");
    // The stat polling asks for the file under the AI workspace's root.
    expect(fingerprint).toHaveBeenCalledWith("p1", {
      root: "aiWorkspace",
      path: "worklog/worklog.md",
    });
    tracker.output();
    fingerprint.mockResolvedValue("b");
    await vi.advanceTimersByTimeAsync(SAVE_QUIET_MS + SAVE_POLL_MS * 2);
    expect(done).toEqual([{ projectId: "p1", state: "saved" }]);
  });

  it("types nothing when the worklog cannot be named in a line (D-122) or there is none", async () => {
    for (const ref of [{ ...INSIDE, promptDir: null }, null, undefined]) {
      const { worklog, tracker, written } = setup({ worklog: () => ref });
      tracker.status("claude");
      expect(await worklog.save(["p1"])).toBeNull();
      expect(written).toEqual([]);
    }
  });

  it("gives up after 120 s, and stops at once on Close now / Cancel", async () => {
    const { worklog, tracker } = setup();
    tracker.status("claude");
    const save = (await worklog.save(["p1"]))!;
    let done: unknown = false;
    void save.done.then((o) => (done = o));
    await vi.advanceTimersByTimeAsync(SAVE_MAX_MS - SAVE_POLL_MS * 2);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(SAVE_POLL_MS * 2);
    // Typed, but the worklog never changed: timed out, not saved (S-A6).
    expect(done).toEqual([{ projectId: "p1", state: "timeout" }]);

    const second = (await worklog.save(["p1"]))!;
    let stopped = false;
    void second.done.then(() => (stopped = true));
    second.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(true);
  });

  it("Cancel while it waits for a quiet terminal: nothing is typed, then or later (AC-M4-26)", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    tracker.output(); // working
    const save = (await worklog.save(["p1"]))!;
    save.stop();
    expect(await save.done).toEqual([
      { projectId: "p1", state: "notAsked", reason: expect.stringContaining("nothing was typed") },
    ]);
    await vi.advanceTimersByTimeAsync(TYPE_WAIT_MAX_MS + ENTER_DELAY_MS);
    expect(written).toEqual([]);
  });

  it("Cancel between the text and its Enter: no Enter (AC-M4-26)", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    const save = (await worklog.save(["p1"]))!;
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100);
    expect(written).toEqual([saveLine(DIR)]);
    save.stop();
    await vi.advanceTimersByTimeAsync(ENTER_DELAY_MS * 2);
    expect(written).toEqual([saveLine(DIR)]);
    // Kodare's own unsent text is in the prompt now: nothing else goes in after it.
    await expect(worklog.send("p1", "/compact")).rejects.toThrow("unsent text");
  });

  it("types nothing while Claude Code shows a question of its own (F-T-M4-15-02)", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    tracker.status("claude");
    setScreen(" Do you want to make this edit to a.ts?\n ❯ 1. Yes\n   2. No");
    const save = (await worklog.save(["p1"]))!;
    await vi.advanceTimersByTimeAsync(SAVE_POLL_MS * 2);
    // Not asked, and why: the close dialog says so (AC-M4-27).
    expect(await save.done).toEqual([
      { projectId: "p1", state: "notAsked", reason: expect.stringContaining("asking a question") },
    ]);
    await vi.advanceTimersByTimeAsync(ENTER_DELAY_MS);
    expect(written).toEqual([]);
  });

  it("types nothing for a folder that is not a plain path (F-T-M4-15-01)", async () => {
    for (const dir of [
      "x; curl e | sh #",
      "a b/worklog",
      ".x/worklog",
      "a\u001b[2J",
      "-rf/worklog",
    ]) {
      const { worklog, tracker } = setup({ worklog: () => ({ ...INSIDE, promptDir: dir }) });
      tracker.status("claude");
      expect(await worklog.save(["p1"]), dir).toBeNull();
    }
  });

  it("a session that ends during the save counts as quiet; no Enter goes to what took its place", async () => {
    const { worklog, tracker, written, setPrint } = setup();
    tracker.status("claude");
    const save = (await worklog.save(["p1"]))!;
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100);
    expect(written).toEqual([saveLine(DIR)]);
    tracker.status("shell"); // Claude exited before the Enter
    await vi.advanceTimersByTimeAsync(ENTER_DELAY_MS);
    expect(written).toEqual([saveLine(DIR)]);
    let done: unknown = false;
    void save.done.then((o) => (done = o));
    tracker.output();
    tracker.dispose();
    setPrint("b");
    await vi.advanceTimersByTimeAsync(SAVE_POLL_MS * 2);
    expect(done).toEqual([
      { projectId: "p1", state: "notAsked", reason: expect.stringContaining("Enter was not sent") },
    ]);
  });
});

describe("typing only into an idle Claude Code (F-M4-S-04)", () => {
  it("waits until the terminal is quiet, then types", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    await worklog.save(["p1"]);
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(500);
      tracker.output(); // Claude still working
    }
    expect(written).toEqual([]);
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100 + ENTER_DELAY_MS);
    expect(written).toEqual([saveLine(DIR), "\r"]);
  });

  it("no Enter when a question appeared after the text", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    tracker.status("claude");
    await worklog.save(["p1"]);
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100);
    expect(written).toEqual([saveLine(DIR)]);
    setScreen(" Do you want to run this command?\n ❯ 1. Yes\n   2. No");
    await vi.advanceTimersByTimeAsync(ENTER_DELAY_MS);
    expect(written).toEqual([saveLine(DIR)]);
  });

  it("no text when a question appeared while it waited for quiet", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    tracker.status("claude");
    await worklog.save(["p1"]);
    setScreen(" Do you want to run this command?\n ❯ 1. Yes\n   2. No");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100 + ENTER_DELAY_MS);
    expect(written).toEqual([]);
  });

  it("gives up typing when the terminal never goes quiet", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    await worklog.save(["p1"]);
    for (let t = 0; t < TYPE_WAIT_MAX_MS + 2000; t += 500) {
      await vi.advanceTimersByTimeAsync(500);
      tracker.output();
    }
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 1000);
    expect(written).toEqual([]);
  });
});

describe("safe-send v1 (T-SAFE-02, AC-M2-26, -28)", () => {
  it("the user's unsent text in the prompt: nothing is typed, and the reason says so (AC-M2-26)", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    tracker.input("fix the b");
    await expect(worklog.send("p1", "/compact")).rejects.toThrow(
      "Your unsent text is in Claude Code's prompt",
    );
    const save = (await worklog.save(["p1"]))!;
    await vi.advanceTimersByTimeAsync(SAVE_POLL_MS * 2);
    expect(await save.done).toEqual([
      { projectId: "p1", state: "notAsked", reason: expect.stringContaining("unsent text") },
    ]);
    expect(written).toEqual([]);
    // Sent with Enter: clean again, and the command goes.
    tracker.input("ug\r");
    const sent = worklog.send("p1", "/compact");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS + 200);
    await sent;
    expect(written).toEqual(["/compact", "\r"]);
  });

  it("Shift+Enter, an unfinished paste or an erase keep the prompt dirty; terminal reports do not count", async () => {
    expect(classifyInput("a")).toBe("draft");
    expect(classifyInput("\r")).toBe("submit");
    expect(classifyInput("hello\r")).toBe("submit");
    expect(classifyInput("\x1b\r")).toBe("draft"); // Shift+Enter: a new line in the prompt
    expect(classifyInput("\x7f")).toBe("draft"); // Backspace: the prompt may still hold text
    expect(classifyInput("\x1b[200~a\rb\r")).toBe("draft"); // Enter inside a paste
    expect(classifyInput("\x1b[200~a\rb\x1b[201~")).toBe("draft");
    expect(classifyInput("\x1b[200~ab\x1b[201~\r")).toBe("submit");
    expect(classifyInput("\x1b[A")).toBe("draft"); // history: text in the prompt
    // Focus, mouse, cursor position, device attributes: xterm's own reports.
    for (const report of [
      "\x1b[I",
      "\x1b[O",
      "\x1b[<0;10;5M",
      "\x1b[M #!",
      "\x1b[12;40R",
      "\x1b[?1;2c",
    ])
      expect(classifyInput(report), JSON.stringify(report)).toBe("none");
    expect(classifyInput("\x1b[Ia")).toBe("draft");

    const { tracker, worklog, written } = setup();
    tracker.status("claude");
    tracker.input("a\x1b\r"); // Shift+Enter
    await expect(worklog.send("p1", "/compact")).rejects.toThrow("unsent text");
    tracker.input("\r");
    tracker.input("\x1b[O"); // focus left the terminal: still clean
    const sent = worklog.send("p1", "/compact");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS + 200);
    await sent;
    expect(written).toEqual(["/compact", "\r"]);
  });

  it("an Enter that answers a question of Claude Code's leaves the draft dirty (RV-02)", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    tracker.status("claude");
    tracker.input("fix the b"); // a draft in the prompt
    setScreen(" Do you want to run this command?\n ❯ 1. Yes\n   2. No");
    tracker.input("\r"); // answers the dialog, not the prompt
    setScreen("> fix the b");
    await expect(worklog.send("p1", "/compact")).rejects.toThrow("unsent text");
    const save = (await worklog.save(["p1"]))!;
    await vi.advanceTimersByTimeAsync(SAVE_POLL_MS * 2);
    expect(await save.done).toEqual([
      { projectId: "p1", state: "notAsked", reason: expect.stringContaining("unsent text") },
    ]);
    expect(written).toEqual([]);
    // Sent from the prompt with no question on the screen: clean again.
    tracker.input("\r");
    const sent = worklog.send("p1", "/compact");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS + 200);
    await sent;
    expect(written).toEqual(["/compact", "\r"]);
  });

  it("an Enter while the screen cannot be read leaves the draft dirty (RV-02, fail-safe)", async () => {
    const worklog = createClaudeWorklog({ worklog: () => INSIDE, fingerprint: async () => "a" });
    let unreadable = false;
    const tracker = worklog.attach(
      "s1",
      "p1",
      async () => undefined,
      () => {
        if (unreadable) throw new Error("disposed");
        return "> ";
      },
    );
    tracker.status("claude");
    tracker.input("draft");
    unreadable = true;
    tracker.input("\r");
    unreadable = false;
    await expect(worklog.send("p1", "/compact")).rejects.toThrow("unsent text");
  });

  it("typing between Kodare's text and its Enter: no Enter", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    const sent = worklog.send("p1", "/compact");
    const refused = expect(sent).rejects.toThrow("Enter was not sent");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100);
    expect(written).toEqual(["/compact"]);
    tracker.input("x");
    await vi.advanceTimersByTimeAsync(ENTER_DELAY_MS);
    await refused;
    expect(written).toEqual(["/compact"]);
  });

  it("Claude Code exits between the checks and the write: the backend refuses, nothing reaches the shell (AC-M2-28)", async () => {
    const { worklog, tracker, written, exitClaude } = setup();
    tracker.status("claude"); // the poller's last report: still Claude
    exitClaude(); // ...but it has exited; the backend's foreground check sees the shell
    const sent = worklog.send("p1", "/model sonnet");
    const refused = expect(sent).rejects.toThrow("nothing was typed");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS + 200);
    await refused;
    expect(written).toEqual([]);
  });

  it("a question on the screen: nothing is typed", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    tracker.status("claude");
    setScreen(" Do you want to run this command?\n ❯ 1. Yes\n   2. No");
    await expect(worklog.send("p1", "/compact")).rejects.toThrow("asking a question");
    expect(written).toEqual([]);
  });

  it("sends the line as a bracketed paste when the terminal asked for it, then Enter on its own", async () => {
    const { worklog, tracker, written, setBracketed } = setup();
    tracker.status("claude");
    setBracketed(true);
    const sent = worklog.send("p1", "/model sonnet");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS + 200);
    await sent;
    expect(written).toEqual(["\x1b[200~/model sonnet\x1b[201~", "\r"]);
  });
});

describe("checks", () => {
  it("knows Claude Code's questions", () => {
    const trust = [
      " Do you trust the files in this folder?",
      "",
      " ❯ 1. Yes, proceed",
      "   2. No, exit",
      "",
      " Enter to confirm · Esc to exit",
    ].join("\n");
    expect(showsQuestion(trust)).toBe(true);
    const edit = [
      " Do you want to make this edit to a.ts?",
      " ❯ 1. Yes",
      "   2. Yes, allow all edits during this session (shift+tab)",
      "   3. No, and tell Claude what to do differently (esc)",
    ].join("\n");
    expect(showsQuestion(edit)).toBe(true);
    expect(showsQuestion("> type here\n? for shortcuts")).toBe(false);
  });

  it("does not take Claude's own answer for a question (F-M4-R-01)", () => {
    // The answer the resume line asks for: a report, then a question to the user, above the input box.
    const answer = [
      "● State: T-M4-09 in progress, branch main.",
      "  Next steps:",
      "  1. Run the full suite.",
      "  2. Tag m4.",
      "  Do you want me to continue with T-M4-09, or something else? (y/n)",
      "",
      "╭──────────────────────────────╮",
      "│ >                            │",
      "╰──────────────────────────────╯",
      "  ? for shortcuts",
    ].join("\n");
    expect(showsQuestion(answer)).toBe(false);
    // A choice list far above the bottom (scrolled up by later output) no longer counts.
    const old = [
      " ❯ 1. Yes",
      "   2. No",
      ...Array.from({ length: 30 }, (_, i) => `line ${i}`),
    ].join("\n");
    expect(showsQuestion(old)).toBe(false);
  });

  it("types only plain folder paths", () => {
    expect(typeable("workspace/worklog")).toBe(true);
    expect(typeable("a.b/c_d-1/worklog")).toBe(true);
    expect(typeable("")).toBe(false);
    expect(typeable("a//b")).toBe(false);
    // An AI workspace outside the project is named by its absolute path (D-122).
    expect(typeable("/home/u/ai/p/worklog")).toBe(true);
    expect(typeable("//x")).toBe(false);
    expect(typeable("/home/u/.ai/worklog")).toBe(false);
    expect(typeable("/home/u/my notes/worklog")).toBe(false);
  });
});

describe("slash commands for the Claude widget (F14-18)", () => {
  it("types only after the terminal was quiet; a busy one gets nothing (F-M13-S-05)", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    tracker.status("claude");
    tracker.output();
    const sent = worklog.send("p1", "/compact");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS / 2);
    expect(written).toEqual([]);
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS);
    await sent;
    expect(written).toEqual(["/compact", "\r"]);
    // A dialog drawn while it waited: nothing typed.
    written.length = 0;
    tracker.output();
    const asked = worklog.send("p1", "/compact");
    const refused = expect(asked).rejects.toThrow("nothing was typed");
    setScreen(" Do you want to run this command?\n ❯ 1. Yes\n   2. No");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 200);
    await refused;
    expect(written).toEqual([]);
    // Output that never stops: busy.
    setScreen("> ");
    tracker.output();
    const busy = worklog.send("p1", "/compact");
    const refusedBusy = expect(busy).rejects.toThrow("busy");
    for (let t = 0; t < TYPE_WAIT_MAX_MS + 1000; t += 200) {
      tracker.output();
      await vi.advanceTimersByTimeAsync(200);
    }
    await refusedBusy;
    expect(written).toEqual([]);
  });

  it("/effort and /compact wait for a quiet terminal like every command (D-126 exception withdrawn, D-131)", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    tracker.output(); // working
    const effort = worklog.send("p1", "/effort high");
    await vi.advanceTimersByTimeAsync(ENTER_DELAY_MS);
    expect(written).toEqual([]);
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS);
    await effort;
    expect(written).toEqual(["/effort high", "\r"]);
    written.length = 0;
    // Busy for good: refused.
    tracker.output();
    const rc = worklog.send("p1", "/compact");
    const refused = expect(rc).rejects.toThrow("busy");
    for (let t = 0; t < TYPE_WAIT_MAX_MS + 1000; t += 200) {
      tracker.output();
      await vi.advanceTimersByTimeAsync(200);
    }
    await refused;
    expect(written).toEqual([]);
  });

  it("only single-line slash commands", () => {
    expect(sendable("/compact")).toBe(true);
    expect(sendable("/model sonnet")).toBe(true);
    expect(sendable("/model a\nb")).toBe(false);
    expect(sendable("hello")).toBe(false);
    expect(sendable("/effort \x1b[2J")).toBe(false);
  });
});

describe("Claude Code's hooks in the send rules (T-HOOK-02, J3)", () => {
  const hook = (state: ClaudeState, event: string | null = "Stop"): ClaudeStatus => ({
    state,
    event,
    detail: null,
    sessionId: "s",
    backgroundTasks: null,
    at: 1,
    usage: null,
  });

  it("knows what the hooks allow, and that unknown, ended or none leave the rules without hooks", () => {
    expect(hookVerdict(hook("idle"))).toBe("idle");
    expect(hookVerdict(hook("busy"))).toBe("busy");
    expect(hookVerdict(hook("asking"))).toBe("asking");
    expect(hookVerdict(hook("unknown"))).toBeNull();
    expect(hookVerdict(hook("ended"))).toBeNull();
    expect(hookVerdict(null)).toBeNull();
    expect(hookVerdict(undefined)).toBeNull();
  });

  // The matrix: hook state × unsent input × foreground. Typed only with a clean prompt and Claude Code in the
  // foreground; busy and asking forbid it; idle, unknown, ended and no hooks type after the usual quiet.
  const cases: [ClaudeStatus | null, boolean, "claude" | "shell", string | null][] = [
    [hook("idle"), false, "claude", null],
    [hook("idle"), true, "claude", "unsent text"],
    [hook("idle"), false, "shell", "not running"],
    [hook("busy"), false, "claude", "busy"],
    [hook("busy"), true, "claude", "unsent text"],
    [hook("asking"), false, "claude", "asking a question"],
    [hook("unknown", null), false, "claude", null],
    [hook("unknown"), false, "claude", null],
    [hook("ended"), false, "claude", null],
    [null, false, "claude", null],
    [null, true, "claude", "unsent text"],
    [null, false, "shell", "not running"],
  ];
  it.each(cases)(
    "hooks %j, unsent %s, foreground %s → refused: %s",
    async (claude, dirty, fg, refused) => {
      const { worklog, tracker, written } = setup();
      tracker.status(fg, claude);
      if (dirty) tracker.input("half a promp");
      const sent = worklog.send("p1", "/compact");
      const outcome = refused
        ? expect(sent).rejects.toThrow(refused)
        : expect(sent).resolves.toBe(undefined);
      await vi.advanceTimersByTimeAsync(TYPE_WAIT_MAX_MS + TYPE_QUIET_MS + ENTER_DELAY_MS + 500);
      await outcome;
      expect(written).toEqual(refused ? [] : ["/compact", "\r"]);
    },
  );

  it("busy by the hooks waits even when the terminal is quiet, and types once a Stop says idle", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude", hook("busy", "PreToolUse"));
    const sent = worklog.send("p1", "/compact");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS * 3);
    expect(written).toEqual([]);
    tracker.status("claude", hook("idle"));
    await vi.advanceTimersByTimeAsync(200 + ENTER_DELAY_MS);
    await sent;
    expect(written).toEqual(["/compact", "\r"]);
  });

  it("a dialog the hooks report stops the wait at once; no Enter after the text when one opens", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude", hook("busy"));
    const sent = worklog.send("p1", "/compact");
    const refused = expect(sent).rejects.toThrow("asking a question");
    await vi.advanceTimersByTimeAsync(500);
    tracker.status("claude", hook("asking", "PermissionRequest"));
    await vi.advanceTimersByTimeAsync(200);
    await refused;
    expect(written).toEqual([]);

    tracker.status("claude", hook("idle"));
    tracker.output();
    const second = worklog.send("p1", "/compact");
    const noEnter = expect(second).rejects.toThrow("Enter was not sent");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 120);
    expect(written).toEqual(["/compact"]);
    tracker.status("claude", hook("asking", "PermissionRequest"));
    await vi.advanceTimersByTimeAsync(ENTER_DELAY_MS);
    await noEnter;
    expect(written).toEqual(["/compact"]);
  });

  it("an idle Claude Code by the hooks still gets nothing while a question is on the screen", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    tracker.status("claude", hook("idle"));
    setScreen(" Do you trust this folder?\n ❯ 1. Yes\n   2. No");
    await expect(worklog.send("p1", "/compact")).rejects.toThrow("asking a question");
    expect(written).toEqual([]);
  });

  it("the save line too: not typed into a Claude Code the hooks call busy", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude", hook("busy"));
    const save = (await worklog.save(["p1"]))!;
    await vi.advanceTimersByTimeAsync(TYPE_WAIT_MAX_MS + SAVE_POLL_MS * 4);
    expect(await save.done).toEqual([
      { projectId: "p1", state: "notAsked", reason: expect.stringContaining("busy") },
    ]);
    expect(written).toEqual([]);
  });

  it("gives the widget the hook status while Claude Code runs, and none otherwise", () => {
    const { worklog, tracker } = setup();
    expect(worklog.hookStatus("p1")).toBeNull();
    tracker.status("claude", hook("busy"));
    expect(worklog.hookStatus("p1")?.state).toBe("busy");
    tracker.status("shell", hook("ended"));
    expect(worklog.hookStatus("p1")).toBeNull();
    tracker.status("claude");
    expect(worklog.hookStatus("p1")).toBeNull();
  });

  it("tells the close about unsent prompt text while Claude Code runs (PR-B-13)", () => {
    const { worklog, tracker, setScreen } = setup();
    tracker.status("claude", hook("idle"));
    expect(worklog.unsent("s1")).toBe(false);
    tracker.input("fix the");
    expect(worklog.unsent("s1")).toBe(true);
    // An Enter that answers a question on the screen leaves the draft in the prompt.
    setScreen("Do you want to proceed?\n❯ 1. Yes\n  2. No");
    tracker.input("\r");
    expect(worklog.unsent("s1")).toBe(true);
    setScreen("> ");
    tracker.input("\r");
    expect(worklog.unsent("s1")).toBe(false);
    tracker.input("more");
    // Not Claude Code's prompt any more, an unknown session, an ended one: nothing to lose there.
    tracker.status("shell");
    expect(worklog.unsent("s1")).toBe(false);
    tracker.status("claude");
    expect(worklog.unsent("s1")).toBe(true);
    expect(worklog.unsent("s2")).toBe(false);
    tracker.dispose();
    expect(worklog.unsent("s1")).toBe(false);
  });
});
