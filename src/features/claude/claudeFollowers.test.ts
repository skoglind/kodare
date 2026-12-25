// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Ipc } from "../../ipc/commands";
import type {
  ClaudeStatus,
  FollowersEvent,
  Given,
  LineKind,
  SaveEvent,
  SaveOutcome,
  Shown,
} from "../../ipc/types";
import { createProjectStore } from "../../state/projectStore";
import { claudeStatus, opened } from "../../test/fixtures";
import { followClaude } from "./claudeFollowers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const QUIET: Shown = {
  usage: null,
  goesOn: false,
  stop: null,
  keepGoing: null,
  untold: [],
  told: [],
  pausing: false,
  saved: null,
};

async function setup() {
  let push: (event: FollowersEvent) => void = () => undefined;
  /** Of the save under way. */
  const save: { event(e: SaveEvent): void; end(o: SaveOutcome[]): void } = {
    event: () => undefined,
    end: () => undefined,
  };
  const ipc = {
    ptyGive: vi.fn(
      async (_session: string, _name: string, _line: string, _kind: LineKind): Promise<Given> => ({
        why: null,
        textTyped: false,
      }),
    ),
    ptyCallOff: vi.fn(async () => undefined),
    projectOpen: vi.fn(async (path: string) => opened(path.slice(1), path)),
    followersListen: vi.fn(async (on: typeof push) => void (push = on)),
    save,
    followersSave: vi.fn((_ids: readonly string[], on: typeof save.event) => {
      save.event = on;
      return new Promise<SaveOutcome[]>((r) => (save.end = r));
    }),
    followersSaveStop: vi.fn(async () => undefined),
  };
  const store = createProjectStore(ipc as unknown as Ipc);
  await store.getState().open("/p1");
  await store.getState().open("/p2");
  const f = followClaude({
    ipc: ipc as unknown as Ipc,
    store,
    notify: vi.fn(),
  });
  const terminal = f.claudeInput.attach("s1", "p1");
  return {
    f,
    ipc,
    terminal,
    report: (state: ClaudeStatus["state"], event: string, at: number) =>
      terminal.status("claude", claudeStatus({ state, event, at })),
    shown: (now: Partial<Shown>) => push({ kind: "shown", id: "p1", shown: { ...QUIET, ...now } }),
    marker: () => f.claudeWaiting.getState().byProject.p1?.kind,
  };
}

it("it waits for the user once Rust has looked at that stop, and not when it goes on by itself", async () => {
  const { report, shown, marker } = await setup();
  report("idle", "Stop", 5);
  expect(marker()).toBeUndefined();
  shown({ stop: 4 });
  expect(marker()).toBeUndefined();
  shown({ stop: 5, goesOn: true });
  expect(marker()).toBeUndefined();
  shown({ stop: 5 });
  expect(marker()).toBe("waiting");
  report("busy", "UserPromptSubmit", 6);
  expect(marker()).toBeUndefined();
});

it("what a pause does is no news, a question is, and so is the end", async () => {
  const { terminal, report, shown, marker } = await setup();
  shown({ stop: 5, pausing: true });
  report("idle", "Stop", 5);
  expect(marker()).toBeUndefined();
  report("asking", "PermissionRequest", 6);
  expect(marker()).toBe("asking");
  report("busy", "PostToolUse", 7);
  expect(marker()).toBeUndefined();
  terminal.status("shell", null);
  expect(marker()).toBe("ended");
});

it("before a close it is shown who saves and who has, and no prompt goes there until it is over", async () => {
  const { f, ipc, report } = await setup();
  report("idle", "Stop", 5);
  const begun = f.saveBeforeClose(["p1", "p2"]);
  expect(ipc.followersSave).toHaveBeenCalledWith(["p1", "p2"], expect.anything());
  ipc.save.event({ kind: "asked", ids: ["p1"] });
  const save = (await begun)!;
  expect(save.projectIds).toEqual(["p1"]);
  const saved = vi.fn();
  save.onSaved(saved);
  ipc.save.event({ kind: "saved", id: "p1" });
  expect(saved).toHaveBeenCalledWith("p1");
  await expect(f.claudeInput.sendPrompt("p1", "x")).rejects.toThrow("Cancelled");
  save.stop();
  expect(ipc.followersSaveStop).toHaveBeenCalled();
  const outcome: SaveOutcome[] = [{ projectId: "p1", state: "saved", reason: null }];
  ipc.save.end(outcome);
  expect(await save.done).toEqual(outcome);
  await f.claudeInput.sendPrompt("p1", "x");
});

it("with nothing to save, or no answer, the close is not held up", async () => {
  const { f, ipc } = await setup();
  ipc.followersSave.mockResolvedValueOnce([]);
  expect(await f.saveBeforeClose(["p1"])).toBeNull();
  ipc.followersSave.mockRejectedValueOnce(new Error("no answer"));
  await expect(f.saveBeforeClose(["p1"])).rejects.toThrow("no answer");
});
