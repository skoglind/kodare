import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IpcError, type Baseline, type Draft } from "../ipc/types";
import { baselineOf, fakeDisk } from "../test/fakeDisk";
import * as D from "./documents";
import { createDocumentsStore } from "./documentsStore";
import {
  createDraftKeeper,
  DRAFT_DELAY_MS,
  DRAFT_MAX_CHARS,
  unkeptCount,
  type FormSource,
} from "./drafts";

const at = (
  path: string,
  text: string,
  baseline: Baseline | null = baselineOf("older"),
): Draft => ({
  key: `file:project:${path}`,
  kind: "file",
  path,
  root: "project",
  title: path,
  text,
  baseline,
  savedMs: 1,
});
const fileDraft = (text: string, baseline: Baseline | null) => at("a.txt", text, baseline);

const untitledDraft = (n: number, text: string): Draft => ({
  key: `untitled:Untitled-${n}`,
  kind: "untitled",
  path: null,
  root: null,
  title: `Untitled-${n}`,
  text,
  baseline: null,
  savedMs: 1,
});

function setup(
  options: { enabled?: boolean; files?: Record<string, string>; forms?: FormSource } = {},
) {
  const { disk, fsReadFile, fsWriteFile } = fakeDisk({ "a.txt": "one", ...options.files });
  const notify = vi.fn();
  const docs = createDocumentsStore("p1", { fsReadFile, fsWriteFile }, notify);
  const stored = new Map<string, Draft>();
  const services = {
    write: vi.fn(async (_id: string, d: Draft) => void stored.set(d.key, { ...d, savedMs: 5 })),
    list: vi.fn(async () => [...stored.values()]),
    remove: vi.fn(async (_id: string, key: string) => void stored.delete(key)),
  };
  const keeper = createDraftKeeper({
    projectId: "p1",
    docs,
    services,
    enabled: options.enabled ?? true,
    notify,
    forms: options.forms,
  });
  const doc = (id: string) => docs.getState().docs.find((d) => d.id === id);
  return { disk, docs, stored, services, keeper, notify, doc, fsReadFile };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("draft keeper", () => {
  it("writes a draft 2 s after the last change, once per text, and deletes it on save", async () => {
    const { docs, stored, services, doc } = setup();
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "one!");
    await vi.advanceTimersByTimeAsync(1900);
    docs.getState().edit("a.txt", "one!!");
    await vi.advanceTimersByTimeAsync(1900);
    expect(services.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(services.write).toHaveBeenCalledTimes(1);
    expect(stored.get("file:project:a.txt")).toMatchObject({
      kind: "file",
      path: "a.txt",
      root: "project",
      title: "a.txt",
      text: "one!!",
      baseline: baselineOf("one"),
    });
    docs.getState().setScroll("a.txt", 10);
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(services.write).toHaveBeenCalledTimes(1);
    await docs.getState().save("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    expect(doc("a.txt")!.text).toBeNull();
    expect(stored.size).toBe(0);
    expect(services.remove).toHaveBeenCalledWith("p1", "file:project:a.txt");
  });

  it("flush writes at once (the session ends); a confirmed close without saving deletes this session's drafts", async () => {
    const { docs, stored, services, keeper } = setup();
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "x");
    await keeper.flush();
    expect(stored.get("file:project:a.txt")?.text).toBe("x");
    // A draft of an earlier session that was not restored yet is not this session's: it stays.
    stored.set("file:project:old.txt", {
      key: "file:project:old.txt",
      kind: "file",
      path: "old.txt",
      root: "project",
      title: "old.txt",
      text: "old",
      baseline: null,
      savedMs: 1,
    });
    await keeper.discardWritten();
    expect([...stored.keys()]).toEqual(["file:project:old.txt"]);
    docs.getState().edit("a.txt", "later");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(services.write).toHaveBeenCalledTimes(1);
  });

  it("keep names what is on disk with its present text; leaveKept leaves it there", async () => {
    const { docs, stored, services, keeper } = setup();
    docs.getState().open("a.txt");
    docs.getState().newUntitled();
    await vi.advanceTimersByTimeAsync(0);
    const untitled = D.untitledId(1);
    docs.getState().edit("a.txt", "x");
    docs.getState().edit(untitled, "u");
    services.write.mockRejectedValueOnce(new Error("disk full"));
    const first = await keeper.keep();
    expect(first.documents.size).toBe(1);
    expect(first.forms).toBe(false);
    const second = await keeper.keep();
    expect([...second.documents].sort()).toEqual([untitled, "a.txt"].sort());
    docs.getState().edit("a.txt", "typed while closing");
    await keeper.leaveKept();
    expect(stored.get("file:project:a.txt")?.text).toBe("typed while closing");
    expect(stored.get("untitled:Untitled-1")?.text).toBe("u");
    // The window is closing: nothing more is written or deleted.
    docs.getState().edit("a.txt", "one");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(stored.size).toBe(2);
  });

  it("a document over the limit is not kept, and a close is told so", async () => {
    const { docs, keeper, services } = setup();
    docs.getState().open("a.txt");
    docs.getState().newUntitled();
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit(D.untitledId(1), "small");
    const all = () => docs.getState().docs;
    docs.getState().edit("a.txt", "x".repeat(DRAFT_MAX_CHARS));
    expect(unkeptCount(all(), true)).toBe(0);
    docs.getState().edit("a.txt", "x".repeat(DRAFT_MAX_CHARS + 1));
    expect(unkeptCount(all(), true)).toBe(1);
    expect(unkeptCount(all(), false)).toBe(2);
    expect([...(await keeper.keep()).documents]).toEqual([D.untitledId(1)]);
    expect(services.write).toHaveBeenCalledTimes(1);
  });
});

describe("draft recovery", () => {
  it("what is not answered yet is there again when the setting only read as off for a moment", async () => {
    const { docs, stored, keeper } = setup();
    stored.set("file:project:a.txt", fileDraft("from the crash", baselineOf("another text")));
    stored.set("untitled:x", { ...untitledDraft(1, "deleted meanwhile"), key: "untitled:x" });
    await keeper.offer();
    keeper.setEnabled(false);
    stored.delete("untitled:x");
    keeper.setEnabled(true);
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "typed now");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(stored.get("file:project:a.txt")?.text).toBe("typed now");
    expect(keeper.store.getState().recovery.map((d) => d.text)).toEqual(["from the crash"]);
    expect([...stored.values()].map((d) => d.text)).toContain("from the crash");
  });

  it("offers the drafts of an earlier session; Restore opens the file with the draft as unsaved changes", async () => {
    const { docs, stored, keeper, notify, doc, disk } = setup({ enabled: false });
    stored.set("file:project:a.txt", fileDraft("one, edited", baselineOf("one")));
    await keeper.offer();
    expect(keeper.store.getState().recovery.map((d) => d.key)).toEqual(["file:project:a.txt"]);
    await keeper.store.getState().restore("file:project:a.txt");
    expect(keeper.store.getState().recovery).toEqual([]);
    expect(docs.getState().activeId).toBe("a.txt");
    expect(doc("a.txt")!.text).toBe("one, edited");
    expect(disk["a.txt"]).toBe("one");
    expect(notify).toHaveBeenLastCalledWith("Restored the draft of a.txt");
    await docs.getState().save("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    expect(stored.size).toBe(0);
  });

  it("Discard deletes the draft; a draft whose file is gone is restored into an untitled document", async () => {
    const { docs, stored, keeper, notify } = setup({ enabled: true });
    stored.set("file:project:a.txt", fileDraft("x", baselineOf("one")));
    stored.set("file:project:gone.txt", at("gone.txt", "kept text", baselineOf("g")));
    await keeper.offer();
    await keeper.store.getState().discard("file:project:a.txt");
    expect(stored.has("file:project:a.txt")).toBe(false);
    await keeper.store.getState().restore("file:project:gone.txt");
    const untitled = docs.getState().docs.find((d) => d.kind === "untitled")!;
    expect(D.currentText(untitled)).toBe("kept text");
    expect(notify.mock.calls.at(-1)![0]).toContain("gone.txt could not be opened");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(stored.has("file:project:gone.txt")).toBe(false);
    expect(stored.get("untitled:Untitled-1")?.text).toBe("kept text");
  });

  it("a draft that still fits its open tab comes back by itself, and nothing else changes", async () => {
    const { docs, stored, keeper, notify, doc, services } = setup();
    stored.set("file:project:a.txt", fileDraft("one, edited", baselineOf("one")));
    docs.getState().open("a.txt", { defer: true });
    docs.getState().openView("settings");
    const seen: string[] = [];
    docs.subscribe((s) => {
      const d = s.docs.find((x) => x.id === "a.txt")!;
      if (d.load.status === "loaded") seen.push(D.currentText(d));
    });
    await keeper.offer();
    expect(doc("a.txt")!.text).toBe("one, edited");
    expect(seen.at(-1)).toBe("one, edited");
    expect(docs.getState().activeId).toBe(D.viewTabId("settings"));
    expect(docs.getState().focusRequest).toBeNull();
    expect(keeper.store.getState().recovery).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(services.write).not.toHaveBeenCalled();
    await docs.getState().save("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    expect(stored.size).toBe(0);
  });

  it("untitled documents come back under their names", async () => {
    const { docs, stored, keeper, notify } = setup();
    stored.set("untitled:Untitled-3", untitledDraft(3, "notes"));
    docs.getState().openView("settings");
    await keeper.offer();
    const untitled = docs.getState().docs.find((d) => d.kind === "untitled")!;
    expect(untitled.title).toBe("Untitled-3");
    expect(D.currentText(untitled)).toBe("notes");
    expect(docs.getState().activeId).toBe(D.viewTabId("settings"));
    expect(notify).not.toHaveBeenCalled();
    docs.getState().edit(untitled.id, "notes!");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect([...stored.values()].map((d) => d.text)).toEqual(["notes!"]);
  });

  it("a draft that cannot be set aside is not written over", async () => {
    const { docs, stored, keeper, services, notify } = setup({ enabled: true });
    stored.set("file:project:a.txt", fileDraft("from the crash", baselineOf("one")));
    await keeper.offer();
    services.write.mockRejectedValueOnce(new IpcError("Io", "disk full"));
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "typed now");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(stored.get("file:project:a.txt")?.text).toBe("from the crash");
    expect(services.write).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.at(-1)![0]).toContain("could not be set aside");
    expect(keeper.store.getState().recovery.map((d) => d.key)).toEqual(["file:project:a.txt"]);
  });

  describe("the user types before the drafts of an earlier session are offered", () => {
    const texts = (t: ReturnType<typeof setup>) => [...t.stored.values()].map((d) => d.text).sort();
    const waiting = (t: ReturnType<typeof setup>) =>
      t.keeper.store.getState().recovery.map((d) => d.text);
    const typeIn = async (t: ReturnType<typeof setup>, kind: "file" | "untitled", text: string) => {
      if (kind === "file") t.docs.getState().open("a.txt");
      else t.docs.getState().newUntitled();
      await vi.advanceTimersByTimeAsync(0);
      t.docs.getState().edit(t.docs.getState().activeId!, text);
    };

    // Looking up the restored tabs can take longer than the draft's delay, on a slow disk.
    it.each([
      ["file", 0],
      ["file", 3000],
      ["untitled", 0],
      ["untitled", 3000],
    ] as const)(
      "both texts are kept and the old one is offered (%s, after %s ms)",
      async (kind, ms) => {
        const t = setup();
        const old =
          kind === "file" ? at("a.txt", "from the crash") : untitledDraft(1, "from the crash");
        t.stored.set(old.key, old);
        await typeIn(t, kind, "typed now");
        await vi.advanceTimersByTimeAsync(ms);
        await t.keeper.offer();
        await vi.advanceTimersByTimeAsync(2000);
        expect(texts(t)).toEqual(["from the crash", "typed now"]);
        expect(waiting(t)).toEqual(["from the crash"]);
        // Answered, the old one goes and the new one stays.
        await t.keeper.store.getState().discard(t.keeper.store.getState().recovery[0]!.key);
        await vi.advanceTimersByTimeAsync(2000);
        expect(texts(t)).toEqual(["typed now"]);
      },
    );

    it("while the drafts cannot be read, nothing is written over them", async () => {
      const t = setup();
      const old = at("a.txt", "from the crash");
      t.stored.set(old.key, old);
      t.services.list.mockRejectedValue(new IpcError("Io", "no folder"));
      await typeIn(t, "file", "typed now");
      await vi.advanceTimersByTimeAsync(2000);
      expect(texts(t)).toEqual(["from the crash"]);
      expect(t.notify.mock.calls.at(-1)![0]).toContain("Could not keep a draft of a.txt");
    });
  });

  it("Restore never replaces unsaved changes in an open tab of the file; the draft stays to answer", async () => {
    const { docs, stored, keeper, doc, notify } = setup();
    stored.set("file:project:a.txt", fileDraft("from the draft", baselineOf("one")));
    await keeper.offer();
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "typed now");
    await keeper.store.getState().restore("file:project:a.txt");
    expect(doc("a.txt")!.text).toBe("typed now");
    expect(keeper.store.getState().recovery.map((d) => d.text)).toEqual(["from the draft"]);
    expect(notify.mock.calls.at(-1)![0]).toContain("Save or discard the changes");
    await vi.advanceTimersByTimeAsync(2000);
    expect([...stored.values()].map((d) => d.text).sort()).toEqual(["from the draft", "typed now"]);
  });

  it("text typed while Restore reads the file is not replaced, and the draft is offered again", async () => {
    const t = setup({ enabled: false });
    t.stored.set("file:project:a.txt", fileDraft("mine", baselineOf("one")));
    await t.keeper.offer();
    const stop = t.docs.subscribe((s) => {
      if (s.docs[0]?.load.status !== "loaded") return;
      stop();
      t.docs.getState().edit("a.txt", "typed");
    });
    await t.keeper.store.getState().restore("file:project:a.txt");
    expect(t.doc("a.txt")!.text).toBe("typed");
    expect(t.keeper.store.getState().recovery).toHaveLength(1);
    expect(t.notify).toHaveBeenLastCalledWith("a.txt has unsaved changes now; the draft is kept");
  });

  it("Restore under another key deletes the old draft only when the new one is written", async () => {
    const key = "window-1-file:project:a.txt";
    for (const fails of [false, true]) {
      const { docs, stored, keeper, services } = setup();
      stored.set(key, { ...fileDraft("mine", baselineOf("one")), key });
      await keeper.offer();
      if (fails) services.write.mockRejectedValue(new IpcError("Io", "disk full"));
      await keeper.store.getState().restore(key);
      await vi.advanceTimersByTimeAsync(0);
      expect(D.currentText(docs.getState().docs[0]!)).toBe("mine");
      expect([...stored.keys()]).toEqual([fails ? key : "file:project:a.txt"]);
    }
  });
});
