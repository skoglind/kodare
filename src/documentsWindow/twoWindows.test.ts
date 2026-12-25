import { afterEach, describe, expect, it, vi } from "vitest";
import type { Draft } from "../ipc/types";
import * as D from "../state/documents";
import { settle, twoWindows } from "../test/twoWindows";

afterEach(() => vi.useRealTimers());

const heldText = (t: ReturnType<typeof twoWindows>, projectId: string) =>
  [...t.panel(projectId).getState().docs, ...t.docs(projectId)].map((d) => D.currentText(d));

async function withUnsaved(keepDrafts: boolean) {
  const t = twoWindows({ keepDrafts });
  await t.ready;
  await t.typeInWindow("p1", "a.txt", "typed in the window");
  return t;
}

for (const keepDrafts of [true, false])
  describe(`close with unsaved text in the Documents window, drafts ${keepDrafts ? "on" : "off"}`, () => {
    it("closing a project hands the text back and the question names the file; a clean tab stays", async () => {
      const t = await withUnsaved(keepDrafts);
      t.app.storeFor("p1").getState().open("b.txt", { here: true });
      await settle();
      const res = await t.closeProjects(["p1"]);
      expect(res).toMatchObject({ go: false, text: ["a.txt"] });
      expect(heldText(t, "p1")).toContain("typed in the window");
      expect(t.docs("p1").map((d) => d.id)).toEqual(["b.txt"]);
    });

    it("closing Kodare asks only about what no draft keeps", async () => {
      const t = await withUnsaved(keepDrafts);
      const res = await t.closeProjects(t.allProjects, () => "discard");
      expect(res).toMatchObject({ go: true, text: keepDrafts ? [] : ["a.txt"] });
      expect(t.texts()).toEqual(keepDrafts ? ["typed in the window"] : []);
      expect(t.disk["a.txt"]).toBe("one");
    });
  });

describe("handing the window's documents back for a close", () => {
  it.each([
    ["timeout", false],
    ["fail", true],
  ] as const)(
    "that ends with %j (drafts on: %j) asks by name before a project or Kodare closes",
    async (fault, keepDrafts) => {
      const t = await withUnsaved(keepDrafts);
      t.fault("return", fault, true);
      for (const ids of [["p1"], t.allProjects]) {
        const res = await t.closeProjects(ids);
        expect(res).toMatchObject({ go: false, text: ["a.txt"] });
        expect(res.asked.map((q) => q.kind)).toEqual(["unanswered"]);
      }
      expect(heldText(t, "p1")).toContain("typed in the window");
    },
  );

  it("text typed while the close questions are open is asked about before the close goes on", async () => {
    const t = twoWindows();
    await t.ready;
    t.app.storeFor("p1").getState().open("a.txt", { here: true });
    await settle();
    t.jobs.push({
      sessionId: "s1",
      foreground: "other",
      cwd: null,
      dir: null,
      claude: null,
      typed: null,
    });
    const res = await t.closeProjects(["p1"], async (q) => {
      if (q.kind !== "jobs") return "cancel";
      await t.typeInWindow("p1", "a.txt", "typed during the question");
      return "close";
    });
    expect(res).toMatchObject({ go: false, text: ["jobs", "a.txt"] });
  });
});

const earlier = (key: string, text = "from the crash"): Draft => {
  const untitled = key.includes("untitled:");
  return {
    key,
    kind: untitled ? "untitled" : "file",
    path: untitled ? null : "c.txt",
    root: untitled ? null : "project",
    title: untitled ? "Untitled-1" : "c.txt",
    text,
    baseline: null,
    savedMs: 5,
  };
};

describe("a draft from an earlier run that the user has not answered", () => {
  const setup = async (key: string) => {
    vi.useFakeTimers();
    const t = twoWindows({
      files: { "c.txt": "on disk" },
      earlierDrafts: [earlier(key)],
    });
    await t.ready;
    await t.panelKeeper("p1").offer();
    return t;
  };

  for (const key of ["file:project:c.txt", "window-file:project:c.txt"])
    it(`is not written over by the Documents window (${key})`, async () => {
      const t = await setup(key);
      await t.typeInWindow("p1", "c.txt", "typed in the window");
      await vi.advanceTimersByTimeAsync(2500);
      expect(t.texts()).toEqual(["from the crash", "typed in the window"]);
    });

  it("discarded or restored, it does not take the draft of the open document along", async () => {
    for (const answer of ["discard", "restore"] as const) {
      const key = "window-file:project:c.txt";
      const t = await setup(key);
      await t.typeInWindow("p1", "c.txt", "typed in the window");
      await vi.advanceTimersByTimeAsync(2500);
      await t.panelKeeper("p1").store.getState()[answer](key);
      expect(t.texts()).toContain("typed in the window");
      await t.sessionEnd();
      expect(t.texts()).toContain("typed in the window");
    }
  });
});

describe("the Documents window's page ends while it holds unsaved text", () => {
  const crashed = async () => {
    vi.useFakeTimers();
    const t = twoWindows();
    await t.ready;
    await t.typeInWindow("p1", "a.txt", "before the crash");
    await vi.advanceTimersByTimeAsync(2500);
    await t.reloadWindow();
    return t;
  };
  const offered = (t: ReturnType<typeof twoWindows>) =>
    t
      .panelKeeper("p1")
      .store.getState()
      .recovery.map((d) => d.text);

  it("offers it at once, and the same file typed in again writes nothing over", async () => {
    const t = await crashed();
    expect(offered(t)).toEqual(["before the crash"]);
    expect(t.notices.join()).toContain("The Documents window stopped");
    await t.typeInWindow("p1", "a.txt", "after the crash");
    await vi.advanceTimersByTimeAsync(2500);
    expect(t.texts()).toEqual(["before the crash", "after the crash"]);
    await t.reloadWindow();
    expect(offered(t)).toEqual(["before the crash", "after the crash"]);
  });

  it("the text of a project closed without the window's answer is not written over when it is open again", async () => {
    vi.useFakeTimers();
    const t = twoWindows();
    await t.ready;
    await t.typeInWindow("p1", "a.txt", "left behind");
    await vi.advanceTimersByTimeAsync(2500);
    await t.reopenInWindow("p1");
    await t.typeInWindow("p1", "a.txt", "typed later");
    await vi.advanceTimersByTimeAsync(2500);
    expect(t.texts()).toEqual(["left behind", "typed later"]);
  });
});

describe("a document moved between the windows", () => {
  const inPanel = async (options: Parameters<typeof twoWindows>[0] = {}) => {
    vi.useFakeTimers();
    const t = twoWindows(options);
    await t.ready;
    const panel = t.panel("p1").getState();
    panel.open("a.txt", { here: true });
    await settle();
    panel.edit("a.txt", "moved text");
    return t;
  };

  it("is asked about by a close while the window is still starting", async () => {
    for (const keepDrafts of [true, false]) {
      const t = await inPanel({ windowLater: true, keepDrafts });
      await t.link.moveToWindow("p1", "a.txt");
      const res = await t.closeProjects(["p1"]);
      expect(res).toMatchObject({ go: false, text: ["a.txt"] });
      expect(D.currentText(t.panel("p1").getState().docs[0]!)).toBe("moved text");
      await t.openWindow();
      expect(t.docs("p1")).toEqual([]);
    }
  });
});

describe("closing the Documents window with unsaved text", () => {
  const FILES = { "a.txt": "one", "b.txt": "two" };
  const typed = async (keepDrafts = true) => {
    vi.useFakeTimers();
    const t = twoWindows({ keepDrafts, files: FILES });
    await t.ready;
    await t.typeInWindow("p1", "a.txt", "typed");
    await vi.advanceTimersByTimeAsync(2500);
    return t;
  };
  type Two = Awaited<ReturnType<typeof typed>>;
  const close = async (t: Two) => {
    await t.closeWindow();
    await settle();
  };
  const closed = (t: Two) => t.windowIpc.documentsWindowClose.mock.calls.length > 0;
  const asks = (t: Two, projectId = "p1") =>
    t.app.storeFor(projectId).getState().pendingClose?.queue ?? [];
  const inPanel = (t: Two, projectId = "p1") =>
    t
      .panel(projectId)
      .getState()
      .docs.map((d) => [d.id, D.currentText(d), D.holdsUnsaved(d)]);
  const stays = (t: Two) => {
    expect(closed(t)).toBe(false);
    expect(asks(t)).toEqual(["a.txt"]);
    expect(t.docs("p1").map((d) => D.currentText(d))).toEqual(["typed"]);
  };

  it("stays open and asks when a draft cannot be written in the main window", async () => {
    const t = await typed();
    t.setDrafts("refused");
    await close(t);
    stays(t);
    expect(inPanel(t)).toEqual([]);
    expect(t.texts()).toEqual(["typed"]);
  });

  for (const [what, channel, fault] of [
    ["the hand-over fails", "toMain", "fail"],
    ["the main window does not get it", "toMain", "drop"],
    ["the main window's answer is lost", "send", "drop"],
  ] as const)
    it(`stays open and asks when ${what}`, async () => {
      const t = await typed();
      // The message that takes the hand-over back still arrives.
      t.fault(channel, fault, channel === "send");
      await close(t);
      expect(closed(t)).toBe(false);
      await vi.advanceTimersByTimeAsync(5000);
      stays(t);
      expect(inPanel(t)).toEqual([]);
      expect(t.texts()).toEqual(["typed"]);
    });

  it("a main window that is too slow gives it back, and does not answer later", async () => {
    const t = await typed();
    t.setDrafts("slow");
    await close(t);
    expect(inPanel(t)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    stays(t);
    t.setDrafts("written");
    await vi.advanceTimersByTimeAsync(5000);
    stays(t);
    expect(inPanel(t)).toEqual([]);
    expect(t.texts()).toEqual(["typed"]);
  });

  it("text typed while it moves is not lost: the window asks", async () => {
    const t = await typed();
    t.setDrafts("slow");
    await close(t);
    t.app.storeFor("p1").getState().edit("a.txt", "typed on");
    t.setDrafts("written");
    await settle();
    expect(closed(t)).toBe(false);
    expect(asks(t)).toEqual(["a.txt"]);
    expect(t.docs("p1").map((d) => D.currentText(d))).toEqual(["typed on"]);
    expect(inPanel(t)).toEqual([]);
  });
});
