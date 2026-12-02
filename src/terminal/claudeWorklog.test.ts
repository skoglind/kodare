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
  showsEmptyPrompt,
  typeable,
  hookVerdict,
  hooksLive,
  submitConfirmed,
  lineDir,
  NOT_TYPED,
  promptable,
  promptPath,
  resumable,
  tellable,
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

  it("an Enter that submits nothing (an empty prompt, hooks live) does not block a send once the box shows empty (TASK-000086)", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    tracker.status("claude", {
      state: "idle",
      event: "Stop",
      detail: null,
      sessionId: "s",
      backgroundTasks: null,
      at: 1,
      usage: null,
    });
    const box = (text: string) =>
      ` Done.\n\n ────────────────────────────────────────\n ❯ ${text}\n ────────────────────────────────────────\n  ⏵⏵ auto mode on`;
    setScreen(box(""));
    tracker.input("\x1b[B"); // Down on the empty prompt: nothing there
    tracker.input("\r"); // Enter: nothing submitted, so no hook confirms it
    const sent = worklog.sendPrompt("p1", "Read x.md and follow it.");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS + 200);
    await sent;
    expect(written).toEqual(["Read x.md and follow it.", "\r"]);
  });

  it("text left in the prompt box still blocks a send (TASK-000086)", async () => {
    const { worklog, tracker, setScreen } = setup();
    tracker.status("claude", {
      state: "idle",
      event: "Stop",
      detail: null,
      sessionId: "s",
      backgroundTasks: null,
      at: 1,
      usage: null,
    });
    tracker.input("fix the b");
    setScreen(
      ` Done.\n\n ────────────────────────────────────────\n ❯ fix the b\n ────────────────────────────────────────\n  ⏵⏵ auto mode on`,
    );
    await expect(worklog.sendPrompt("p1", "Read x.md.")).rejects.toThrow("unsent text");
  });

  it("showsEmptyPrompt: only Claude Code's box with nothing in it", () => {
    const r = " ────────────────────────────────────────";
    expect(showsEmptyPrompt(`x\n${r}\n ❯ \n${r}\n  ⏵⏵ auto`)).toBe(true);
    expect(showsEmptyPrompt(`x\n${r}\n ❯ fix\n${r}`)).toBe(false);
    // A multi-line draft whose first line is empty.
    expect(showsEmptyPrompt(`x\n${r}\n ❯ \n   more\n${r}`)).toBe(false);
    // A greyed suggestion is text on the screen: not empty (fail-safe).
    expect(showsEmptyPrompt(`x\n${r}\n ❯ Try "fix lint errors"\n${r}`)).toBe(false);
    // No box (a question, another screen): not empty.
    expect(showsEmptyPrompt(" ❯ 1. Yes\n   2. No")).toBe(false);
  });

  it("keys that answer Claude Code's folder-trust question leave a clean prompt clean (TASK-000086)", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    tracker.status("claude");
    // A folder new to Claude Code: its own question first, "No, exit" chosen.
    setScreen(
      " Quick safety check: Is this a project you created or one you trust?\n" +
        " ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel",
    );
    tracker.input("\x1b[B"); // Down: to "Yes, I trust this folder"
    tracker.input("\r"); // confirms it
    setScreen(" Nothing is in progress. Continue?\n 1. Wait\n 2. Something else\n\n> ");
    const sent = worklog.sendPrompt("p1", "Read x.md and follow it.");
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS + 200);
    await sent;
    expect(written).toEqual(["Read x.md and follow it.", "\r"]);
  });

  it("a draft typed before a question stays dirty while the question is answered (RV-02)", async () => {
    const { worklog, tracker, setScreen } = setup();
    tracker.status("claude");
    tracker.input("fix the b");
    setScreen(" Do you want to run this command?\n ❯ 1. Yes\n   2. No");
    tracker.input("\x1b[B");
    tracker.input("\r");
    setScreen("> fix the b");
    await expect(worklog.send("p1", "/compact")).rejects.toThrow("unsent text");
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

  it("knows Claude Code 2.1.332's dialogs without numbers by their footer (T-INV-31)", () => {
    // As rendered by Claude Code 2.1.332 (2026-11-30): the folder-trust dialog, whose cursor starts on "No, exit".
    const trust = [
      " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source",
      " project, or work from your team). If not, take a moment to review what's in this folder first.",
      " Claude Code'll be able to read, edit, and execute files here.",
      " Security guide",
      " ❯ No, exit",
      "   Yes, I trust this folder",
      " Enter to confirm · Esc to cancel",
    ].join("\n");
    expect(showsQuestion(trust)).toBe(true);
    // An MCP server's form (elicitation): the cursor on a field, then on Accept / Decline.
    const form = [
      "  MCP server “elicit” requests your input",
      "  Which colour?",
      "  ❯ * Colour: Type something…",
      "    Accept    Decline",
      "  Esc to cancel · ↑/↓ to navigate · Backspace to unset",
    ].join("\n");
    expect(showsQuestion(form)).toBe(true);
    expect(
      showsQuestion(
        "  Which colour?\n    ✔ Colour: blue\n  ❯ Accept    Decline\n  Esc to cancel · ↑/↓ to navigate",
      ),
    ).toBe(true);
    // The question tool (numbered) and the permission dialog of 2.1.332.
    const ask = [
      "Pick one?",
      "❯ 1. Alpha",
      "     first",
      "  2. Beta",
      "     second",
      "  3. Type something.",
      "  4. Chat about this",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ].join("\n");
    expect(showsQuestion(ask)).toBe(true);
    // The input box at rest and during a turn: no question.
    const idle = [
      "● OK",
      "✻ Cogitated for 0s · done 12:03",
      "────────────────",
      "❯ half a prompt",
      "────────────────",
      "  ⏸ manual mode on · ? for shortcuts",
    ].join("\n");
    expect(showsQuestion(idle)).toBe(false);
    const busy = [
      "❯ DOLONG",
      "· Warping…",
      "────────────────",
      "❯",
      "────────────────",
      "  ⏸ plan mode on (shift+tab to cycle) · esc to interrupt",
    ].join("\n");
    expect(showsQuestion(busy)).toBe(false);
    // Claude's own answer that mentions the footer, far above the bottom, does not count.
    expect(
      showsQuestion(
        ["Press Esc to cancel a dialog.", "❯ next", "────", "────", "  ? for shortcuts"].join("\n"),
      ),
    ).toBe(false);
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

  it("a send aborted while it waits for an idle Claude Code types nothing (the widget's Cancel, WB-10)", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    tracker.output(); // working
    const abort = new AbortController();
    const sent = worklog.send("p1", "/compact", abort.signal);
    const refused = expect(sent).rejects.toThrow(NOT_TYPED.cancelled);
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS / 2);
    abort.abort();
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS);
    await refused;
    expect(written).toEqual([]);
    // A later send without the aborted signal is typed as usual.
    const again = worklog.send("p1", "/compact", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS);
    await again;
    expect(written).toEqual(["/compact", "\r"]);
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

  it("tells who asks for the project's hook status after each report and when the terminal ends (T-INV-19)", () => {
    const changed = vi.fn();
    const { worklog, tracker } = setup({ changed });
    const seen: (string | null)[] = [];
    changed.mockImplementation((id: string) => seen.push(worklog.hookStatus(id)?.state ?? null));
    tracker.status("claude", hook("asking"));
    tracker.status("claude", hook("busy"));
    tracker.dispose();
    expect(changed.mock.calls).toEqual([["p1"], ["p1"], ["p1"]]);
    expect(seen).toEqual(["asking", "busy", null]);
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
    // With live hooks the Enter counts once they report the prompt submitted (T-INV-31).
    expect(worklog.unsent("s1")).toBe(true);
    tracker.status("claude", { ...hook("busy", "UserPromptSubmit"), at: Date.now() + 1 });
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

  describe("an Enter counts as sent once the hooks confirm it (D-152 residual, RV-02 rest, T-INV-31)", () => {
    const at = (h: ClaudeStatus, t: number): ClaudeStatus => ({ ...h, at: t });

    it("a `\\` + Enter is a new line in Claude Code 2.1.332's prompt: no UserPromptSubmit, the draft stays", () => {
      const { worklog, tracker } = setup();
      tracker.status("claude", at(hook("idle"), Date.now() - 5000));
      tracker.input("foo\\");
      tracker.input("\r");
      expect(worklog.unsent("s1")).toBe(true);
      // Polls with nothing new: still dirty, never by a timeout.
      vi.advanceTimersByTime(5000);
      tracker.status("claude", at(hook("idle"), Date.now() - 10_000));
      expect(worklog.unsent("s1")).toBe(true);
      // The next Enter sends whatever the prompt holds; its UserPromptSubmit confirms it.
      tracker.input("bar");
      tracker.input("\r");
      expect(worklog.unsent("s1")).toBe(true);
      tracker.status("claude", at(hook("busy", "UserPromptSubmit"), Date.now() + 40));
      expect(worklog.unsent("s1")).toBe(false);
    });

    it("idle when typed: any later event confirms it (a turn can begin and end between two polls)", () => {
      const { worklog, tracker } = setup();
      tracker.status("claude", at(hook("idle"), 1));
      tracker.input("hello\r");
      expect(worklog.unsent("s1")).toBe(true);
      tracker.status("claude", at(hook("idle", "Stop"), Date.now() + 800));
      expect(worklog.unsent("s1")).toBe(false);
    });

    it("busy or asking when typed: only a UserPromptSubmit or SessionStart after it confirms it", () => {
      const { worklog, tracker } = setup();
      tracker.status("claude", at(hook("busy", "PreToolUse"), 1));
      tracker.input("queued\r");
      tracker.status("claude", at(hook("idle", "Stop"), Date.now() + 500));
      expect(worklog.unsent("s1")).toBe(true);
      tracker.status("claude", at(hook("busy", "UserPromptSubmit"), Date.now() + 600));
      expect(worklog.unsent("s1")).toBe(false);
    });

    it("typing after the Enter cancels the confirmation; an event from before the Enter never confirms", () => {
      const { worklog, tracker } = setup();
      tracker.status("claude", at(hook("idle"), 1));
      tracker.input("one\r");
      tracker.input("tw");
      tracker.status("claude", at(hook("busy", "UserPromptSubmit"), Date.now() + 10));
      expect(worklog.unsent("s1")).toBe(true);
      tracker.input("o\r");
      tracker.status("claude", at(hook("busy", "UserPromptSubmit"), Date.now() - 10));
      expect(worklog.unsent("s1")).toBe(true);
    });

    it("commands (`/`) and shell mode (`!`) fire no UserPromptSubmit: their Enter clears at once", () => {
      const { worklog, tracker } = setup();
      tracker.status("claude", at(hook("idle"), 1));
      tracker.input("/");
      tracker.input("help");
      tracker.input("\r");
      expect(worklog.unsent("s1")).toBe(false);
      tracker.input("!echo hi\r");
      expect(worklog.unsent("s1")).toBe(false);
      // An Enter on an empty prompt changes nothing.
      tracker.input("\r");
      expect(worklog.unsent("s1")).toBe(false);
    });

    it("without live hooks (none, no event yet, ended, a claude started by hand) an Enter clears as before", () => {
      for (const h of [
        null,
        hook("unknown", null),
        hook("ended", "SessionEnd"),
        { ...hook("unknown", null), sessionId: null, unhooked: true },
      ]) {
        const { worklog, tracker } = setup();
        tracker.status("claude", h);
        tracker.input("hello\r");
        expect(worklog.unsent("s1"), JSON.stringify(h)).toBe(false);
      }
    });

    it("knows which hook statuses confirm an Enter", () => {
      const s = { at: 100, idle: false };
      expect(submitConfirmed(s, at(hook("busy", "UserPromptSubmit"), 101))).toBe(true);
      expect(submitConfirmed(s, at(hook("idle", "SessionStart"), 101))).toBe(true);
      expect(submitConfirmed(s, at(hook("busy", "PreToolUse"), 101))).toBe(false);
      expect(submitConfirmed(s, at(hook("busy", "UserPromptSubmit"), 100))).toBe(false);
      expect(submitConfirmed({ at: 100, idle: true }, at(hook("busy", "PreToolUse"), 101))).toBe(
        true,
      );
      expect(submitConfirmed({ at: 100, idle: true }, at(hook("ended", "SessionEnd"), 101))).toBe(
        false,
      );
      expect(submitConfirmed(s, null)).toBe(false);
      expect(hooksLive(hook("idle"))).toBe(true);
      expect(hooksLive(hook("unknown"))).toBe(true); // after an Esc: the hooks still report
      expect(hooksLive(hook("unknown", null))).toBe(false);
      expect(hooksLive({ ...hook("unknown"), unhooked: true })).toBe(false);
    });
  });
});

describe("the worklog folder from the terminal's directory (STAB-17)", () => {
  it("is named relative to where Claude Code runs; an absolute one stays", () => {
    expect(lineDir(DIR, null)).toBe(DIR);
    expect(lineDir(DIR, ".")).toBe(DIR);
    expect(lineDir(DIR, "")).toBe(DIR);
    expect(lineDir(DIR, "src")).toBe("../workspace/worklog");
    expect(lineDir(DIR, "src/my dir/x")).toBe("../../../workspace/worklog");
    expect(lineDir(DIR, "workspace")).toBe("worklog");
    expect(lineDir(DIR, "workspace/notes")).toBe("../worklog");
    expect(lineDir(DIR, "workspace/worklog")).toBe(".");
    expect(lineDir(DIR, "workspace/worklog/old")).toBe("..");
    expect(lineDir(DIR, "workspaces")).toBe("../workspace/worklog");
    expect(lineDir("/home/u/ai/worklog", "src")).toBe("/home/u/ai/worklog");
    // Unknown or not below the root: as the backend gave it.
    expect(lineDir(DIR, "/elsewhere")).toBe(DIR);
    expect(lineDir(DIR, "../x")).toBe(DIR);
  });

  it("types `..` steps and `.`, never other dotted names", () => {
    expect(typeable("../workspace/worklog")).toBe(true);
    expect(typeable("../../worklog")).toBe(true);
    expect(typeable("..")).toBe(true);
    expect(typeable(".")).toBe(true);
    expect(typeable("../.x/worklog")).toBe(false);
    expect(typeable("a/../b")).toBe(false);
    expect(typeable("/../etc")).toBe(false);
    expect(typeable("...")).toBe(false);
    expect(typeable("../")).toBe(false);
  });

  it("the save line names the folder from each Claude terminal's directory", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    const deep: string[] = [];
    const other = worklog.attach(
      "s2",
      "p1",
      async (d) => {
        deep.push(d);
      },
      () => "> ",
      () => false,
      () => "src/app",
    );
    other.status("claude");
    const save = (await worklog.save(["p1"]))!;
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100 + ENTER_DELAY_MS);
    expect(written).toEqual([saveLine(DIR), "\r"]);
    expect(deep).toEqual([saveLine("../../workspace/worklog"), "\r"]);
    save.stop();
  });
});

describe("Resume anyway (T-INV-30)", () => {
  const LINE =
    'Kodare: read workspace/worklog/README.md and workspace/worklog/worklog.md ("Current state" first). Do not start any work until I say so.';

  it("types the withheld line and Enter into that session once it is quiet", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    const typed = worklog.resume("s1", LINE);
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100 + ENTER_DELAY_MS);
    await typed;
    expect(written).toEqual([LINE, "\r"]);
  });

  it("never answers Claude Code's own question, and types only Kodare's single line", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    tracker.status("claude");
    setScreen(" Do you trust the files in this folder?\n ❯ 1. Yes, proceed\n   2. No, exit");
    await expect(worklog.resume("s1", LINE)).rejects.toThrow(NOT_TYPED.question);
    setScreen("> ");
    await expect(worklog.resume("s1", "Kodare: a\nrm -rf ~")).rejects.toThrow("nothing was typed");
    await expect(worklog.resume("s1", "/exit")).rejects.toThrow("nothing was typed");
    await expect(worklog.resume("s9", LINE)).rejects.toThrow(NOT_TYPED.notRunning);
    tracker.status("shell");
    await expect(worklog.resume("s1", LINE)).rejects.toThrow(NOT_TYPED.notRunning);
    expect(written).toEqual([]);
    expect(resumable(LINE)).toBe(true);
  });
});

describe("telling Claude Code a decision was answered (T-DEC-07)", () => {
  const LINE = "Kodare: DEC-000012 answered — read it with `kodare-decision show DEC-000012`.";
  const hook = (state: ClaudeState): ClaudeStatus => ({
    state,
    event: "Stop",
    detail: null,
    sessionId: "s",
    backgroundTasks: null,
    at: 1,
    usage: null,
  });

  it("types the line and Enter into an idle Claude Code with a clean prompt", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude", hook("idle"));
    const told = worklog.tell("p1", LINE);
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 100 + ENTER_DELAY_MS);
    await expect(told).resolves.toEqual({ typed: true });
    expect(written).toEqual([LINE, "\r"]);
    expect(tellable(LINE)).toBe(true);
  });

  it("refuses at once, without waiting, when Claude Code is busy, asking, has a draft or is not running", async () => {
    const { worklog, tracker, written, setScreen } = setup();
    const notTyped = (reason: string) => ({ typed: false, reason, textTyped: false });
    await expect(worklog.tell("p1", LINE)).resolves.toEqual(notTyped(NOT_TYPED.notRunning));
    tracker.status("claude", hook("busy"));
    await expect(worklog.tell("p1", LINE)).resolves.toEqual(notTyped(NOT_TYPED.busy));
    tracker.status("claude", hook("asking"));
    await expect(worklog.tell("p1", LINE)).resolves.toEqual(notTyped(NOT_TYPED.question));
    tracker.status("claude", hook("idle"));
    setScreen(" Do you want to proceed?\n ❯ 1. Yes\n   2. No");
    await expect(worklog.tell("p1", LINE)).resolves.toEqual(notTyped(NOT_TYPED.question));
    setScreen("> ");
    tracker.input("half a promp");
    await expect(worklog.tell("p1", LINE)).resolves.toEqual(notTyped(NOT_TYPED.unsent));
    tracker.input("t\r");
    await expect(worklog.tell("p1", "Kodare: a\nb")).resolves.toMatchObject({
      typed: false,
      textTyped: false,
    });
    await expect(worklog.tell("p1", "/exit")).resolves.toMatchObject({ typed: false });
    expect(written).toEqual([]);
  });

  it("says the text reached the prompt when only its Enter was held back", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude", hook("idle"));
    const told = worklog.tell("p1", LINE);
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + 120);
    expect(written).toEqual([LINE]);
    tracker.input("x"); // the user types between the text and its Enter
    await vi.advanceTimersByTimeAsync(ENTER_DELAY_MS);
    await expect(told).resolves.toMatchObject({ typed: false, textTyped: true });
    expect(written).toEqual([LINE]);
  });
});

describe("the upper terminal's controller for M8 delivery (TASK-000067, AC-M8-13, AC-M8-20)", () => {
  const LINE = "Read .kodare/prompts/workspace-init.md and follow it.";
  const PATH = ".kodare/prompts/workspace-init.md";

  it("says what runs in the upper terminal", () => {
    const { worklog, tracker } = setup();
    expect(worklog.upperState("p1")).toBe("none"); // no report yet
    expect(worklog.upperState("other")).toBe("none"); // no session
    tracker.status("shell");
    expect(worklog.upperState("p1")).toBe("shell");
    tracker.status("other");
    expect(worklog.upperState("p1")).toBe("other");
    tracker.status("claude");
    expect(worklog.upperState("p1")).toBe("claude");
    tracker.dispose();
    expect(worklog.upperState("p1")).toBe("none");
  });

  it("types a prompt line with Enter into an idle Claude Code", async () => {
    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    const sent = worklog.sendPrompt("p1", LINE, [PATH]);
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS + 200);
    await sent;
    expect(written).toEqual([LINE, "\r"]);
  });

  it("refuses on a question, another foreground program or a path that is not plain, writing nothing", async () => {
    const question = setup();
    question.tracker.status("claude");
    question.setScreen(
      " Do you trust the files in this folder?\n ❯ 1. Yes, proceed\n   2. No, exit",
    );
    await expect(question.worklog.sendPrompt("p1", LINE, [PATH])).rejects.toThrow(
      NOT_TYPED.question,
    );
    expect(question.written).toEqual([]);

    for (const fg of ["shell", "other", "exited"] as const) {
      const other = setup();
      other.tracker.status(fg);
      await expect(other.worklog.sendPrompt("p1", LINE, [PATH])).rejects.toThrow(
        NOT_TYPED.notRunning,
      );
      expect(other.written).toEqual([]);
    }

    const { worklog, tracker, written } = setup();
    tracker.status("claude");
    for (const path of ["a b/init.md", "x; rm -rf ~", "$(id)/a.md", "`id`.md", "-x/a.md"])
      await expect(worklog.sendPrompt("p1", `Read ${path} and follow it.`, [path])).rejects.toThrow(
        NOT_TYPED.pathNotPlain,
      );
    // A path the line does not contain is refused too: the check is of what is typed.
    await expect(worklog.sendPrompt("p1", LINE, ["other/init.md"])).rejects.toThrow(
      NOT_TYPED.pathNotPlain,
    );
    await vi.advanceTimersByTimeAsync(TYPE_QUIET_MS + ENTER_DELAY_MS);
    expect(written).toEqual([]);
  });

  it("prompt paths: plain names, a leading dot allowed, no . or .. steps", () => {
    for (const ok of [PATH, "/home/u/p/.kodare/a.md", "a/b_c-d.1/e", "init.md"])
      expect(promptPath(ok), ok).toBe(true);
    for (const bad of [
      "",
      "/",
      "../a.md",
      "a/../b",
      "./a",
      "a//b",
      "-x/a",
      "a b",
      "a;b",
      "~/a",
      "a/",
    ])
      expect(promptPath(bad), bad).toBe(false);
  });

  it("only plain prompt lines: no commands, shell mode or control characters", () => {
    expect(promptable(LINE)).toBe(true);
    for (const bad of ["", "/clear", "!rm -rf ~", " lead", "a\nb", "a\x1b[2J", "x".repeat(4001)])
      expect(promptable(bad), JSON.stringify(bad)).toBe(false);
  });
});
