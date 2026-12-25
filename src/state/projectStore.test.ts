import { describe, expect, it } from "vitest";
import { FakeBackend } from "../test/fixtures";
import { createProjectStore } from "./projectStore";

const ids = (s: ReturnType<typeof createProjectStore>) => s.getState().projects.map((p) => p.id);

describe("project store", () => {
  it("concurrent opens of the same directory produce one tab, even if answers arrive out of order", async () => {
    // Backend commands may finish in any order: the first answer is held until the second call was answered.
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

  it("closing and reopening the same root at once yields one fresh tab and no notices", async () => {
    // The release is queued with opens, so they cannot interleave.
    const backend = new FakeBackend();
    // A command on a worker thread: the backend performs the release later than it receives it.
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
});
