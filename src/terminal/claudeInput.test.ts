import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Given, LineKind } from "../ipc/types";
import {
  CALL_OFF_POLL_MS,
  createClaudeInput,
  NOT_TYPED,
  type ClaudeInputDeps,
} from "./claudeInput";

const HAS: Given = { why: null, textTyped: false, mayBeTold: false };

/** Rust's side: a line is given at once, or waits until `answer` or a call-off. */
function setup(over: Partial<ClaudeInputDeps> = {}) {
  const on = { waits: false };
  const waiting = new Map<string, (given: Given) => void>();
  const give = vi.fn((_session: string, name: string, _line: string, _kind: LineKind) =>
    on.waits ? new Promise<Given>((done) => waiting.set(name, done)) : Promise.resolve(HAS),
  );
  const answer = (given: Given) => {
    waiting.forEach((done) => done(given));
    waiting.clear();
  };
  const callOff = vi.fn(async (name: string) => {
    waiting.get(name)?.({ why: NOT_TYPED.cancelled, textTyped: false, mayBeTold: false });
    waiting.delete(name);
  });
  const input = createClaudeInput({
    give,
    callOff,
    ...over,
  });
  return {
    input,
    give,
    callOff,
    answer,
    on,
    tracker: input.attach("s1", "p1"),
    lines: () => give.mock.calls.map(([session, , line, kind]) => [session, line, kind]),
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a line is handed over as what it is", () => {
  it("each to the terminal of the project, and only while Claude Code runs there", async () => {
    const { input, tracker, give, lines } = setup();
    const all = () => [
      input.send("p1", "/compact"),
      input.send("p1", "/compact", new AbortController().signal),
      input.sendPrompt("p1", "Read a/b.md.", ["a/b.md"]),
      input.resume("s1", "Kodare: read x/worklog.md"),
    ];
    for (const foreground of ["shell", "other", "exited"] as const) {
      tracker.status(foreground);
      for (const sent of all()) await expect(sent).rejects.toThrow("Claude Code is not running");
    }
    expect(give).not.toHaveBeenCalled();
    tracker.status("claude");
    await Promise.all(all());
    expect(lines()).toEqual([
      ["s1", "/compact", { kind: "command", idleOnly: false, patient: false }],
      ["s1", "/compact", { kind: "command", idleOnly: false, patient: true }],
      ["s1", "Read a/b.md.", { kind: "prompt" }],
      ["s1", "Kodare: read x/worklog.md", { kind: "resume" }],
    ]);
    expect(new Set(give.mock.calls.map((c) => c[1])).size).toBe(4);
  });

  it("one that is not wanted any more is called off until it is answered", async () => {
    const { input, tracker, on, callOff, give, answer } = setup();
    tracker.status("claude");
    on.waits = true;
    const stop = new AbortController();
    const sent = expect(input.sendPrompt("p1", "x", [], stop.signal)).rejects.toThrow("gone");
    await vi.advanceTimersByTimeAsync(CALL_OFF_POLL_MS * 5);
    expect(callOff).not.toHaveBeenCalled();
    callOff.mockResolvedValue(undefined);
    stop.abort();
    await vi.advanceTimersByTimeAsync(CALL_OFF_POLL_MS * 2);
    const name = give.mock.calls[0]![1];
    expect(callOff.mock.calls).toEqual([[name], [name]]);
    answer({ why: "gone", textTyped: false, mayBeTold: false });
    await sent;
    await vi.advanceTimersByTimeAsync(CALL_OFF_POLL_MS * 5);
    expect(callOff).toHaveBeenCalledTimes(2);
    // Not wanted from the start: it is never handed over.
    await expect(input.sendPrompt("p1", "x", [], stop.signal)).rejects.toThrow(NOT_TYPED.cancelled);
    expect(give).toHaveBeenCalledTimes(1);
  });

  it("a path that is not plain, or not in the line, goes nowhere", async () => {
    const { input, tracker, give } = setup();
    tracker.status("claude");
    for (const path of ["$(id)/a.md", "b.md"])
      await expect(input.sendPrompt("p1", "Read $(id)/a.md.", [path])).rejects.toThrow(
        NOT_TYPED.pathNotPlain,
      );
    expect(give).not.toHaveBeenCalled();
  });
});

it("no prompt goes to a project that saves before a close, nor one on its way", async () => {
  const { input, tracker, lines, on, callOff } = setup();
  tracker.status("claude");
  on.waits = true;
  const before = expect(input.sendPrompt("p1", "x")).rejects.toThrow(NOT_TYPED.cancelled);
  const over = input.hold(["p1"]);
  await vi.advanceTimersByTimeAsync(CALL_OFF_POLL_MS);
  expect(callOff).toHaveBeenCalledTimes(1);
  await before;
  await expect(input.sendPrompt("p1", "y")).rejects.toThrow(NOT_TYPED.cancelled);
  over();
  on.waits = false;
  await input.sendPrompt("p1", "z");
  expect(lines().map((l) => l[1])).toEqual(["x", "z"]);
});

it("starts Claude Code with a line only from an idle shell, and only a plain one", async () => {
  const LINE = "Read .kodare/prompts/workspace-init.md and follow it.";
  const PATH = ".kodare/prompts/workspace-init.md";
  const { input, tracker, give } = setup();
  const start = vi.fn((_line: string) => true);
  const starting = "The Claude Code terminal is starting. Try again in a moment.";
  tracker.status("shell");
  await expect(input.startWithPrompt("p1", LINE, [PATH])).rejects.toThrow(starting);
  const unregister = input.registerStarter("p1", start);
  await expect(input.startWithPrompt("p1", "!rm -rf ~")).rejects.toThrow(NOT_TYPED.notPlain);
  for (const path of ["$(id)/a.md", "other/init.md"])
    await expect(
      input.startWithPrompt("p1", "Read $(id)/a.md and follow it.", [path]),
    ).rejects.toThrow(NOT_TYPED.pathNotPlain);
  for (const foreground of ["claude", "other", "exited"] as const) {
    tracker.status(foreground);
    await expect(input.startWithPrompt("p1", LINE, [PATH])).rejects.toThrow(
      "Another program runs in the Claude Code terminal",
    );
  }
  expect(start).not.toHaveBeenCalled();
  tracker.status("shell");
  await input.startWithPrompt("p1", LINE, [PATH]);
  expect(start.mock.calls).toEqual([[LINE]]);
  start.mockReturnValueOnce(false);
  await expect(input.startWithPrompt("p1", LINE)).rejects.toThrow(starting);
  // A terminal that has gone does not take a newer one's place away.
  const newer = vi.fn(() => true);
  const unregisterNewer = input.registerStarter("p1", newer);
  unregister();
  await input.startWithPrompt("p1", LINE);
  expect(newer).toHaveBeenCalledTimes(1);
  unregisterNewer();
  await expect(input.startWithPrompt("p1", LINE)).rejects.toThrow(starting);
  expect(give).not.toHaveBeenCalled();
});
