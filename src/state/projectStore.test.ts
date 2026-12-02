// T-M1-05 — project store wired to a fake backend (AC-M1-09 U, AC-M1-10..12 U).
import { describe, expect, it } from "vitest";
import { FakeBackend } from "../test/fixtures";
import { opened } from "../test/fixtures";
import { MAX_NOTICES } from "./notices";
import { createProjectStore } from "./projectStore";

const ids = (s: ReturnType<typeof createProjectStore>) => s.getState().projects.map((p) => p.id);

describe("project store", () => {
  it("opens projects in order and activates each new one", async () => {
    const store = createProjectStore(new FakeBackend());
    await store.getState().open("/w/a");
    await store.getState().open("/w/b");
    expect(ids(store)).toEqual(["p1", "p2"]);
    expect(store.getState().activeId).toBe("p2");
    expect(store.getState().projects[0]).toMatchObject({ name: "a", root: "/w/a" });
  });

  it("opening the same directory again (also via a symlink) activates it without a duplicate", async () => {
    // AC-M1-09: the backend canonicalizes; "/link" resolves to "/w/a".
    const store = createProjectStore(new FakeBackend({ "/link": "/w/a" }));
    await store.getState().open("/w/a");
    await store.getState().open("/w/b");
    await store.getState().open("/link");
    expect(ids(store)).toEqual(["p1", "p2"]);
    expect(store.getState().activeId).toBe("p1");
  });

  it("concurrent opens of the same directory produce one tab, even if answers arrive out of order", async () => {
    // Async backend commands may finish in any order: hold the first answer until the second call was answered.
    const backend = new FakeBackend();
    const original = backend.projectOpen.bind(backend);
    let releaseFirst = () => {};
    const firstHeld = new Promise<void>((r) => (releaseFirst = r));
    let call = 0;
    backend.projectOpen = async (p) => {
      const n = ++call;
      const result = await original(p);
      if (n === 1) await firstHeld;
      else releaseFirst();
      return result;
    };
    setTimeout(releaseFirst, 50); // with serialized opens the second call only starts after the first returns
    const store = createProjectStore(backend);
    await Promise.all([store.getState().open("/w/a"), store.getState().open("/w/a")]);
    expect(ids(store)).toEqual(["p1"]);
    expect([...backend.open.keys()]).toEqual(["p1"]);
  });

  it("a failed open shows a notice and changes nothing else", async () => {
    const store = createProjectStore(new FakeBackend({}, ["/gone"]));
    await store.getState().open("/w/a");
    await store.getState().open("/gone");
    expect(ids(store)).toEqual(["p1"]);
    expect(store.getState().activeId).toBe("p1");
    expect(store.getState().notices.map((n) => n.text)).toEqual([
      "Could not open /gone: it does not exist",
    ]);
  });

  it("backend notices from opening are shown", async () => {
    const backend = new FakeBackend();
    const original = backend.projectOpen.bind(backend);
    backend.projectOpen = async (p) => ({
      ...(await original(p)),
      notices: ["state will not be saved"],
    });
    const store = createProjectStore(backend);
    await store.getState().open("/w/a");
    expect(store.getState().notices.map((n) => n.text)).toEqual(["state will not be saved"]);
    store.getState().dismissNotice(store.getState().notices[0]!.id);
    expect(store.getState().notices).toEqual([]);
  });

  it("closing releases the project in the backend and activates a neighbour; last close → empty", async () => {
    const backend = new FakeBackend();
    const store = createProjectStore(backend);
    for (const p of ["/w/a", "/w/b", "/w/c"]) await store.getState().open(p);
    store.getState().activate("p2");
    await store.getState().close("p2");
    expect(ids(store)).toEqual(["p1", "p3"]);
    expect(store.getState().activeId).toBe("p3");
    expect([...backend.open.keys()]).toEqual(["p1", "p3"]);
    await store.getState().close("p3");
    await store.getState().close("p1");
    expect(store.getState().projects).toEqual([]);
    expect(store.getState().activeId).toBeNull();
    expect(backend.open.size).toBe(0);
  });

  it("a project the backend still holds after a failed close can be opened again", async () => {
    const backend = new FakeBackend();
    const store = createProjectStore(backend);
    await store.getState().open("/w/a");
    const realClose = backend.projectClose.bind(backend);
    backend.projectClose = async () => {
      throw { kind: "Io", message: "boom" };
    };
    await store.getState().close("p1");
    expect(store.getState().notices.map((n) => n.text)).toEqual([
      "Could not close /w/a cleanly: boom",
    ]);
    backend.projectClose = realClose;
    await store.getState().open("/w/a");
    expect(ids(store)).toEqual(["p2"]);
    expect(store.getState().activeId).toBe("p2");
  });

  it("switching and per-project layout updates go through the pure transitions", async () => {
    const store = createProjectStore(new FakeBackend());
    await store.getState().open("/w/a");
    await store.getState().open("/w/b");
    store.getState().updateLayout("p1", (l) => ({ ...l, explorerWidth: 333 }));
    store.getState().switchRelative(1);
    expect(store.getState().activeId).toBe("p1");
    expect(store.getState().projects[0]?.state.layout.explorerWidth).toBe(333);
    expect(store.getState().projects[1]?.state.layout.explorerWidth).toBe(260);
  });

  it("open resolves to the project id, or null on failure", async () => {
    const store = createProjectStore(new FakeBackend({ "/link": "/w/a" }, ["/gone"]));
    expect(await store.getState().open("/w/a")).toBe("p1");
    expect(await store.getState().open("/link")).toBe("p1");
    expect(await store.getState().open("/gone")).toBeNull();
  });

  it("closing and reopening the same root at once yields one fresh tab and no notices", async () => {
    // Review F-T-M1-05-01: the backend release is queued with opens, so they cannot interleave.
    const backend = new FakeBackend();
    // The backend performs the release later than it receives it (async command on a worker thread).
    const realClose = backend.projectClose.bind(backend);
    backend.projectClose = async (id) => {
      await new Promise((r) => setTimeout(r, 5));
      return realClose(id);
    };
    const store = createProjectStore(backend);
    await store.getState().open("/w/a");
    await Promise.all([store.getState().close("p1"), store.getState().open("/w/a")]);
    expect(ids(store)).toEqual(["p2"]);
    expect([...backend.open.keys()]).toEqual(["p2"]);
    expect(store.getState().notices).toEqual([]);
    expect(backend.calls).toEqual(["open /w/a", "close p1", "open /w/a"]);
  });

  it("beforeRelease runs after the tab is removed and before the backend release", async () => {
    // Review F-T-M1-05-02: T-M1-07 flushes the pending save here.
    const backend = new FakeBackend();
    const seen: string[] = [];
    const store = createProjectStore(backend, {
      beforeRelease: async (p) => {
        seen.push(`flush ${p.id} tabs=${ids(store).join(",")} backend=${[...backend.open.keys()]}`);
      },
    });
    await store.getState().open("/w/a");
    await store.getState().close("p1");
    expect(seen).toEqual(["flush p1 tabs= backend=p1"]);
    expect(backend.open.size).toBe(0);
  });

  it("a failing beforeRelease is reported and the project is still released", async () => {
    const backend = new FakeBackend();
    const store = createProjectStore(backend, {
      beforeRelease: () => Promise.reject({ kind: "NotWritable", message: "read-only" }),
    });
    await store.getState().open("/w/a");
    await store.getState().close("p1");
    expect(store.getState().notices.map((n) => n.text)).toEqual([
      "Could not save /w/a before closing: read-only",
    ]);
    expect(backend.open.size).toBe(0);
  });

  it("an already-open answer for an unknown project that persists after release is reported", async () => {
    // Review F-T-M1-05-06
    const backend = new FakeBackend();
    backend.projectOpen = async () => opened("ghost", "/w/a", { alreadyOpen: true, state: null });
    backend.projectClose = async () => {};
    const store = createProjectStore(backend);
    expect(await store.getState().open("/w/a")).toBeNull();
    expect(store.getState().projects).toEqual([]);
    expect(store.getState().notices).toHaveLength(1);
  });

  it("actions that change nothing do not notify subscribers", async () => {
    // Review F-T-M1-05-07: persistence subscribers must not see spurious changes.
    const store = createProjectStore(new FakeBackend());
    await store.getState().open("/w/a");
    let changes = 0;
    const unsubscribe = store.subscribe(() => changes++);
    store.getState().activate("unknown");
    store.getState().activate("p1");
    store.getState().switchRelative(1); // single project: stays active
    store.getState().updateLayout("unknown", (l) => ({ ...l, explorerWidth: 1 }));
    await store.getState().close("unknown");
    expect(changes).toBe(0);
    store.getState().updateLayout("p1", (l) => ({ ...l, explorerWidth: 300 }));
    expect(changes).toBe(1);
    unsubscribe();
  });

  it("does not repeat a notice that is already shown; it can appear again after dismissal", () => {
    const store = createProjectStore(new FakeBackend());
    const s = () => store.getState();
    s().notify("Claude Code is not started automatically in nu.");
    s().notify("Claude Code is not started automatically in nu.");
    s().notify("other");
    expect(s().notices.map((n) => n.text)).toEqual([
      "Claude Code is not started automatically in nu.",
      "other",
    ]);
    s().dismissNotice(s().notices[0]!.id);
    s().notify("Claude Code is not started automatically in nu.");
    expect(s().notices).toHaveLength(2);
  });

  // T-INV-59: levels (warning by default), the bound, Dismiss all.
  it("notices have a level (warning unless given), are bounded and can all be dismissed", () => {
    const store = createProjectStore(new FakeBackend());
    const s = () => store.getState();
    s().notify("Could not open the link");
    s().notify("Copied a.txt.", "info");
    s().notify("Could not save a.txt", "error");
    expect(s().notices.map((n) => n.level)).toEqual(["warning", "info", "error"]);
    for (let i = 0; i < 20; i++) s().notify(`w${i}`);
    expect(s().notices.length).toBeLessThanOrEqual(MAX_NOTICES);
    expect(s().notices.some((n) => n.level === "error")).toBe(true);
    s().dismissAllNotices();
    expect(s().notices).toEqual([]);
  });
});
