// The pane's side (React, xterm's add-ons, the clipboard) is in TerminalPane.test.tsx.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PtyHandlers, PtyStart } from "../ipc/commands";
import type { SessionStatus, SpawnResult } from "../ipc/types";
import { spawnResult } from "../test/fixtures";
import { flush } from "../test/flush";
import { STOPPED_TEXT } from "./restartGuard";
import {
  ACK_BYTES,
  attachTerminalSession,
  chunkText,
  exitText,
  sessionText,
  START_FAILED_TEXT,
  type SessionTerminal,
  type TerminalSessionProps,
  WRITE_CHUNK_CHARS,
} from "./terminalSession";

afterEach(() => {
  vi.useRealTimers();
});

const bytes = (text: string) => new TextEncoder().encode(text);

function setup(over: Partial<TerminalSessionProps> = {}) {
  const written: string[] = [];
  const listeners: {
    data?: (d: string) => void;
    binary?: (d: string) => void;
    resize?: () => void;
  } = {};
  const gone = { dispose: () => undefined };
  const t = {
    cols: 80,
    rows: 24,
    modes: { bracketedPasteMode: false },
    write: (d: string | Uint8Array, done?: () => void) => {
      written.push(typeof d === "string" ? d : new TextDecoder().decode(d));
      done?.();
    },
    resize: vi.fn((cols: number, rows: number) => {
      Object.assign(t, { cols, rows });
      listeners.resize?.();
    }),
    clear: vi.fn(),
    onData: (cb: (d: string) => void) => ((listeners.data = cb), gone),
    onBinary: (cb: (d: string) => void) => ((listeners.binary = cb), gone),
    onResize: (cb: () => void) => ((listeners.resize = cb), gone),
  };
  const spawns: {
    dir: string | null;
    prompt?: string | null;
    handlers: PtyHandlers;
    answer(r?: Partial<SpawnResult>): Promise<unknown>;
    fail(kind?: string): Promise<unknown>;
  }[] = [];
  const ipc = {
    ptyAttach: vi.fn(
      (_id: string, _role: string, _handlers: PtyHandlers): Promise<SpawnResult | null> =>
        Promise.resolve(null),
    ),
    ptySpawn: vi.fn(
      (_id: string, _role: string, { cwd: dir, prompt }: PtyStart, handlers: PtyHandlers) =>
        new Promise<SpawnResult>((resolve, reject) =>
          spawns.push({
            dir,
            prompt,
            handlers,
            answer: (r = {}) => {
              resolve(spawnResult({ sessionId: `s${spawns.length}`, ...r }));
              return flush();
            },
            fail: (kind = "Io") => {
              reject({ kind, message: "no shell" });
              return flush();
            },
          }),
        ),
    ),
    ptyWrite: vi.fn((_id: string, _data: string) => Promise.resolve()),
    ptyWriteBinary: vi.fn((_id: string, _data: Uint8Array) => Promise.resolve()),
    ptyResize: vi.fn(() => Promise.resolve()),
    ptyKill: vi.fn((_id: string) => Promise.resolve()),
    ptyCwd: vi.fn(() => Promise.resolve<string | null>("sub")),
    ptyAck: vi.fn((_id: string, _bytes: number) => Promise.resolve()),
    ptyClear: vi.fn(() => Promise.resolve()),
  };
  /** Kept after the watch ends. */
  const watched = new Map<string, (s: SessionStatus) => void>();
  const unwatch = vi.fn((_id: string) => undefined);
  const status = {
    watch: vi.fn((id: string, cb: (s: SessionStatus) => void) => {
      watched.set(id, cb);
      return () => unwatch(id);
    }),
  };
  const events = {
    withheld: vi.fn(),
    interrupted: vi.fn(),
    outdated: vi.fn(),
    shellDir: vi.fn(),
    restored: vi.fn(),
    report: vi.fn(),
  };
  const props = {
    projectId: "p1",
    role: "claude",
    active: true,
    cwd: "src",
    root: "/r",
    ipc,
    status,
    notify: vi.fn(),
    onCwd: vi.fn(),
    onBusy: vi.fn(),
    ...over,
  } as unknown as TerminalSessionProps;
  const session = attachTerminalSession(t as unknown as SessionTerminal, () => props, events);
  return {
    session,
    t,
    written,
    spawns,
    ipc,
    events,
    props,
    unwatch,
    type: (d: string) => listeners.data!(d),
    mouse: (d: string) => listeners.binary!(d),
    resized: () => listeners.resize!(),
    report: (id: string, s: Partial<SessionStatus>) =>
      watched.get(id)!({
        sessionId: id,
        foreground: "shell",
        cwd: null,
        dir: null,
        claude: null,
        typed: null,
        ...s,
      }),
    begin: async () => {
      session.begin();
      await flush();
    },
  };
}

describe("a terminal that runs already", () => {
  const RUNNING = spawnResult({ sessionId: "r1", cwd: "start" });

  /** `drawn`: xterm has written the screen. */
  async function attached(over: Partial<TerminalSessionProps> = {}, start = RUNNING) {
    const all = setup(over);
    let page!: PtyHandlers;
    let answer!: (r: SpawnResult | null) => void;
    all.ipc.ptyAttach.mockImplementation((_id, _role, handlers) => {
      page = handlers;
      return new Promise((resolve) => (answer = resolve));
    });
    const waiting: (() => void)[] = [];
    const { write } = all.t;
    all.t.write = (d, done) => write(d, () => waiting.push(() => done?.()));
    await all.begin();
    return {
      ...all,
      page,
      drawn: () => waiting.splice(0).forEach((done) => done()),
      answer: () => (answer(start), flush()),
    };
  }

  it("is taken over with its screen and its size, and none is started", async () => {
    const watching = { attach: vi.fn(() => ({ output: vi.fn() })) };
    const { page, answer, drawn, written, t, ipc, spawns, props, type, events, session } =
      await attached({ worklog: watching as never });
    await answer();
    page.onScreen({ cols: 120, rows: 40 });
    expect(t.resize).toHaveBeenCalledWith(120, 40);
    page.onData(bytes("the screen"));
    page.onData(bytes("later"));
    expect(session.restoring()).toBe(true);
    // xterm's own report on the mode in the screen; the user's keys count.
    type("\x1b[O");
    type("x");
    expect(ipc.ptyWrite.mock.calls).toEqual([["r1", "x"]]);
    expect(events.restored).not.toHaveBeenCalled();
    drawn();
    expect(events.restored).toHaveBeenCalledTimes(1);
    expect(session.restoring()).toBe(false);
    type("\x1b[O");
    expect(ipc.ptyWrite).toHaveBeenLastCalledWith("r1", "\x1b[O");
    expect(written).toEqual(["the screen", "later"]);
    expect(spawns).toHaveLength(0);
    // The recorded folder is newer than the one it was started in.
    expect(session.cwd()).toBe("src");
    expect(props.onCwd).not.toHaveBeenCalled();
  });

  it("gets a size only when its screen is drawn, and acknowledges a screen drawn before the answer", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const early = await attached();
    await early.answer();
    expect(early.ipc.ptyResize).not.toHaveBeenCalled();
    const { page, answer, drawn, ipc, t } = await attached();
    page.onScreen({ cols: 0, rows: 0 });
    expect(t.resize).not.toHaveBeenCalled();
    page.onData(new Uint8Array(300_000));
    drawn();
    expect(ipc.ptyAck).not.toHaveBeenCalled();
    await answer();
    expect(ipc.ptyAck.mock.calls).toEqual([["r1", 300_000]]);
    expect(ipc.ptyResize).toHaveBeenCalledWith("r1", 80, 24);
  });

  it("that was lost without having ended is taken over again, not replaced", async () => {
    const lost = { code: null, signal: null };
    const { page, answer, ipc, spawns, written } = await attached();
    await answer();
    page.onExit(lost);
    await flush();
    expect(written).toEqual(["\r\n\x1b[90m[Kodare has lost this terminal.]\x1b[0m\r\n"]);
    expect(ipc.ptyAttach).toHaveBeenCalledTimes(2);
    const again = ipc.ptyAttach.mock.calls[1]![2];
    again.onScreen({ cols: 80, rows: 24 });
    again.onData(bytes("the screen"));
    // Its text from before is in the new screen too.
    expect(written.slice(1)).toEqual(["\x1bc", "the screen"]);
    await answer();
    expect(spawns).toHaveLength(0);
  });

  it("outlives a pane that is gone before the answer", async () => {
    const { answer, ipc, session, spawns } = await attached();
    session.dispose();
    await answer();
    expect(ipc.ptyKill).not.toHaveBeenCalled();
    expect(spawns).toHaveLength(0);
  });
});

describe("the first start", () => {
  it("holds output and input that come before the spawn result: the session line is first", async () => {
    const { begin, spawns, written, type, ipc, session } = setup();
    await begin();
    spawns[0]!.handlers.onData(bytes("early"));
    type("ls\r");
    session.send("dropped: no session yet");
    expect(written).toEqual([]);
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    await spawns[0]!.answer();
    spawns[0]!.handlers.onData(bytes("later"));
    expect(written).toEqual([sessionText("/r", "src"), "early", "later"]);
    expect(ipc.ptyWrite.mock.calls).toEqual([["s1", "ls\r"]]);
    session.send("x");
    expect(ipc.ptyWrite).toHaveBeenLastCalledWith("s1", "x");
  });

  it("a shell that exits before the spawn result never becomes the input's target", async () => {
    const { begin, spawns, written, type, ipc } = setup();
    await begin();
    spawns[0]!.handlers.onExit({ code: 1, signal: null });
    expect(spawns).toHaveLength(2);
    await spawns[0]!.answer({ sessionId: "dead" });
    type("a");
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    await spawns[1]!.answer({ sessionId: "live" });
    expect(ipc.ptyWrite.mock.calls).toEqual([["live", "a"]]);
    expect(written).toEqual([exitText({ code: 1, signal: null }), sessionText("/r", "src")]);
  });

  it("ends the session of a spawn that is answered after the dispose", async () => {
    const { begin, spawns, session, ipc, written } = setup();
    await begin();
    session.dispose();
    await spawns[0]!.answer();
    spawns[0]!.handlers.onData(bytes("late"));
    expect(ipc.ptyKill.mock.calls).toEqual([["s1"]]);
    expect(written).toEqual([]);
  });

  it("leaves a running shell alone at the dispose, and neither shows its output nor starts it again", async () => {
    const { begin, spawns, session, ipc, written } = setup();
    await begin();
    await spawns[0]!.answer();
    session.dispose();
    spawns[0]!.handlers.onData(bytes("late"));
    spawns[0]!.handlers.onExit({ code: 0, signal: null });
    expect(ipc.ptyKill).not.toHaveBeenCalled();
    expect(written).toEqual([sessionText("/r", "src")]);
    expect(spawns).toHaveLength(1);
  });
});

describe("a restart", () => {
  it("ignores the replaced session's output, exit and status; input typed meanwhile goes to the new one", async () => {
    const { begin, spawns, session, type, ipc, written, report, props, unwatch } = setup();
    await begin();
    await spawns[0]!.answer();
    session.restart();
    session.restart(); // one at a time
    spawns[0]!.handlers.onExit({ code: 0, signal: null }); // before the new one starts
    expect(unwatch.mock.calls).toEqual([["s1"]]);
    type("typed");
    await flush();
    expect(spawns.map((s) => s.dir)).toEqual(["src", "sub"]);
    const before = [...written];
    spawns[0]!.handlers.onData(bytes("stale"));
    spawns[0]!.handlers.onExit({ code: null, signal: "SIGHUP" });
    report("s1", { foreground: "other", cwd: "stale" });
    expect(written).toEqual(before);
    expect(props.onBusy).not.toHaveBeenCalled();
    expect(session.cwd()).toBe("src");
    await spawns[1]!.answer({ sessionId: "s2", cwd: "sub" });
    expect(ipc.ptyWrite.mock.calls).toEqual([["s2", "typed"]]);
    expect(session.cwd()).toBe("sub");
    expect(spawns).toHaveLength(2);
  });

  it("that fails ends the old session and drops the input; only Enter tries again", async () => {
    const { begin, spawns, session, type, ipc, written, events } = setup();
    await begin();
    await spawns[0]!.answer();
    session.restart();
    type("lost");
    await flush();
    await spawns[1]!.fail();
    expect(ipc.ptyKill.mock.calls).toEqual([["s1"]]);
    expect(events.report).toHaveBeenCalledWith("Could not start the terminal", expect.anything());
    expect(written.at(-1)).toBe(START_FAILED_TEXT);
    type("x");
    expect(spawns).toHaveLength(2);
    type("\r");
    expect(spawns).toHaveLength(3);
    await spawns[2]!.answer();
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
  });

  it("is automatic after an exit, in the last directory, and stops when the shell keeps exiting", async () => {
    const { begin, spawns, type, written, report } = setup();
    await begin();
    await spawns[0]!.answer();
    report("s1", { cwd: "deep/er" });
    spawns[0]!.handlers.onExit({ code: 0, signal: null });
    expect(spawns[1]!.dir).toBe("deep/er");
    spawns[1]!.handlers.onExit({ code: 0, signal: null });
    expect(spawns).toHaveLength(2);
    expect(written.at(-1)).toBe(STOPPED_TEXT);
    // The result of the start that ended the attempts comes after its exit.
    await spawns[1]!.answer();
    expect(written.at(-1)).toBe(STOPPED_TEXT);
    type("\r");
    expect(spawns).toHaveLength(3);
  });

  it("after Install and start installs nothing: only that one start may", async () => {
    const { begin, spawns, session, ipc } = setup({ install: true });
    await begin();
    await spawns[0]!.answer();
    spawns[0]!.handlers.onExit({ code: 0, signal: null });
    await spawns[1]!.answer();
    session.restart();
    await flush();
    expect(ipc.ptySpawn.mock.calls.map((c) => c[2].install)).toEqual([true, false, false]);
  });

  it("with Kodare's first prompt starts Claude Code once with it, in the project root; not during a start", async () => {
    let starter: ((line: string) => boolean) | undefined;
    const unregister = vi.fn();
    const worklog = {
      attach: () => ({ output: vi.fn(), status: vi.fn(), dispose: vi.fn() }),
      registerStarter: (_id: string, start: (line: string) => boolean) => {
        starter = start;
        return unregister;
      },
    } as unknown as TerminalSessionProps["worklog"];
    const { begin, spawns, session, ipc } = setup({ worklog });
    await begin();
    expect(starter!("Kodare: read it")).toBe(false);
    await spawns[0]!.answer();
    expect(starter!("Kodare: read it")).toBe(true);
    await flush();
    expect(spawns[1]).toMatchObject({ dir: null, prompt: "Kodare: read it" });
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
    await spawns[1]!.answer();
    spawns[1]!.handlers.onExit({ code: 0, signal: null });
    expect(spawns[2]!.prompt).toBeNull();
    session.dispose();
    expect(unregister).toHaveBeenCalledTimes(1);
  });
});

describe("what goes to the shell", () => {
  async function running() {
    const all = setup();
    await all.begin();
    await all.spawns[0]!.answer();
    return { ...all, sent: () => all.ipc.ptyWrite.mock.calls.map((c) => c[1]) };
  }

  it("a large paste goes whole and in order; one that is refused in part still ends the paste mode", async () => {
    const { type, ipc, sent } = await running();
    const big = `\x1b[200~${"x".repeat(WRITE_CHUNK_CHARS)}${"y".repeat(WRITE_CHUNK_CHARS)}\x1b[201~`;
    type(big);
    expect(sent().length).toBeGreaterThan(1);
    expect(sent().join("")).toBe(big);
    ipc.ptyWrite.mockClear();
    ipc.ptyWrite.mockImplementation((_id, data) =>
      data.endsWith("y\x1b[201~") ? Promise.reject(new Error("busy")) : Promise.resolve(),
    );
    type(big);
    await flush();
    expect(sent().at(-1)).toBe("\x1b[201~");
    expect(sent().filter((x) => x === "\x1b[201~")).toHaveLength(1);
  });

  it("the backend hears in steps how much is shown, also of what came before the session was known", async () => {
    const { begin, spawns, ipc } = setup();
    await begin();
    const output = (bytes: number) => spawns[0]!.handlers.onData(new Uint8Array(bytes));
    output(ACK_BYTES);
    expect(ipc.ptyAck).not.toHaveBeenCalled();
    await spawns[0]!.answer();
    output(ACK_BYTES / 2);
    expect(ipc.ptyAck.mock.calls).toEqual([["s1", ACK_BYTES]]);
    output(ACK_BYTES / 2);
    expect(ipc.ptyAck).toHaveBeenCalledTimes(2);
  });
});

describe("helpers", () => {
  it("splits large input below the limit and never inside a surrogate pair", () => {
    // 🙂 is two UTF-16 units, at 2 and 3.
    expect(chunkText("ab🙂cd", 3)).toEqual(["ab", "🙂c", "d"]);
  });
});
