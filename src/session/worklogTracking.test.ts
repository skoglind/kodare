import { describe, expect, it, vi } from "vitest";
import { IpcError, type AiwsStatus, type WorklogInfo } from "../ipc/types";
import type { DocumentsStoreApi } from "../state/documentsStore";
import { createProjectSession } from "./projectSession";
import { trackWorklog } from "./worklogTracking";

const status = (path: string, state: AiwsStatus["state"] = "ok"): AiwsStatus => ({
  configured: path,
  source: "global",
  path,
  wirePath: null,
  homePath: null,
  insideRoot: false,
  state,
  needsConfirmation: false,
  caution: null,
  owner: { kind: "self" },
  previous: null,
  heldBy: null,
});

const inside: WorklogInfo = {
  root: "project",
  dir: "workspace/worklog",
  created: [],
  promptDir: "workspace/worklog",
};
const outside: WorklogInfo = {
  root: "aiWorkspace",
  dir: "worklog",
  created: ["worklog/README.md", "worklog/worklog.md"],
  promptDir: "/home/u/ai/worklog",
};

const settle = () => new Promise((r) => setTimeout(r, 0));

function setup(answers: (() => Promise<WorklogInfo | null>)[]) {
  const session = createProjectSession("p1", {} as DocumentsStoreApi);
  const ensure = vi.fn(() => answers.shift()!());
  const notify = vi.fn();
  const changed = vi.fn();
  trackWorklog(session, { ensure, notify, name: "alpha", changed });
  return { session, ensure, notify, changed };
}

describe("the project's worklog follows its AI workspace (T-M5-06)", () => {
  it("is ensured at open, and again under the new root when the AI workspace changes", async () => {
    const { session, ensure, changed } = setup([async () => inside, async () => outside]);
    expect(session.worklog).toBeNull(); // asked
    await settle();
    expect(session.worklog).toEqual(inside);
    // The first status answer is only the baseline; the same answer again changes nothing.
    session.aiwsStatus.emit(status("/p/workspace"));
    session.aiwsStatus.emit(status("/p/workspace"));
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    // A settings reload names an AI workspace outside the project: the worklog, the widgets and the watch set follow.
    session.aiwsStatus.emit(status("/home/u/ai"));
    await settle();
    expect(ensure).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(session.worklog).toEqual(outside);
  });

  it("follows Create (missing → ok) and a new owner", async () => {
    const { session, ensure } = setup([async () => null, async () => inside, async () => null]);
    await settle();
    expect(session.worklog).toBeUndefined(); // no AI workspace yet
    session.aiwsStatus.emit(status("/p/workspace", "missing"));
    session.aiwsStatus.emit(status("/p/workspace", "ok"));
    await settle();
    expect(session.worklog).toEqual(inside);
    // Another project took ownership: this one keeps no worklog (the backend refuses quietly, said at open).
    session.aiwsStatus.emit({
      ...status("/p/workspace"),
      owner: { kind: "other", projectId: "x", projectRoot: "/q", name: "q" },
    });
    await settle();
    expect(ensure).toHaveBeenCalledTimes(3);
    expect(session.worklog).toBeUndefined();
  });

  it("says why when another open project holds the AI workspace, and keeps no worklog", async () => {
    const held =
      "The AI workspace /home/u/ai is in use by the project beta (/b), open in Kodare (process 7).";
    const { session, notify } = setup([
      async () => {
        throw new IpcError("Unavailable", held);
      },
    ]);
    await settle();
    expect(session.worklog).toBeUndefined();
    expect(notify).toHaveBeenCalledWith(`No worklog for alpha: ${held}`);
  });

  it("ignores an older answer and anything after the project closed", async () => {
    let first: (info: WorklogInfo) => void = () => undefined;
    const { session } = setup([
      () => new Promise<WorklogInfo>((r) => (first = r)),
      async () => outside,
    ]);
    session.aiwsStatus.emit(status("/p/workspace"));
    session.aiwsStatus.emit(status("/home/u/ai"));
    await settle();
    first(inside);
    await settle();
    expect(session.worklog).toEqual(outside);
    session.dispose();
    session.aiwsStatus.emit(status("/elsewhere"));
    expect(session.worklog).toEqual(outside);
  });

  it("is ensured again when another project's lock goes (T-M5-08: Check again after it closed)", async () => {
    const { session, ensure } = setup([async () => null, async () => outside]);
    await settle();
    const held = { projectRoot: "/b", name: "b", pid: 7, thisProject: false };
    session.aiwsStatus.emit({ ...status("/home/u/ai"), heldBy: held });
    session.aiwsStatus.emit({ ...status("/home/u/ai"), heldBy: held });
    expect(ensure).toHaveBeenCalledTimes(1);
    session.aiwsStatus.emit(status("/home/u/ai"));
    await settle();
    expect(ensure).toHaveBeenCalledTimes(2);
    expect(session.worklog).toEqual(outside);
  });
});
