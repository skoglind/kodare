// T-P10-03 — drafts of unsaved documents for crash recovery (J12, D-144).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IpcError, type Baseline, type Draft, type FileContent } from "../ipc/types";
import * as D from "./documents";
import { createDocumentsStore } from "./documentsStore";
import { createDraftKeeper, DRAFT_DELAY_MS, draftKey } from "./drafts";

const base = (text: string): Baseline => ({
  mtimeNs: "1",
  size: text.length,
  sha256: `h-${text}`,
});

function setup(options: { enabled?: boolean; files?: Record<string, string> } = {}) {
  const disk: Record<string, string> = { "a.txt": "one", ...options.files };
  const fsReadFile = vi.fn(async (_id: string, path: string): Promise<FileContent> => {
    const text = disk[path];
    if (text === undefined) throw new IpcError("NotFound", `${path} does not exist`);
    return { kind: "text", text, editable: true, baseline: base(text) };
  });
  const fsWriteFile = vi.fn(async (_id: string, path: string, content: string) => {
    disk[path] = content;
    return { kind: "saved" as const, baseline: base(content) };
  });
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

describe("draft keeper (J12, D-144)", () => {
  it("writes a draft 2 s after the last change, once per text, and deletes it on save", async () => {
    const { docs, stored, services, doc } = setup();
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "one!");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS - 500);
    docs.getState().edit("a.txt", "one!!");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS - 500);
    // Debounced: nothing yet.
    expect(services.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(services.write).toHaveBeenCalledTimes(1);
    expect(stored.get("file:project:a.txt")).toMatchObject({
      kind: "file",
      path: "a.txt",
      root: "project",
      title: "a.txt",
      text: "one!!",
      baseline: base("one"),
    });
    // A scroll or another unrelated change writes nothing new.
    docs.getState().setScroll("a.txt", 10);
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(services.write).toHaveBeenCalledTimes(1);
    // Saved: the draft goes at once.
    await docs.getState().save("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    expect(doc("a.txt")!.text).toBeNull();
    expect(stored.size).toBe(0);
    expect(services.remove).toHaveBeenCalledWith("p1", "file:project:a.txt");
  });

  it("an undone change or a discarded tab deletes the draft", async () => {
    const { docs, stored } = setup();
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "x");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(stored.size).toBe(1);
    docs.getState().edit("a.txt", "one");
    await vi.advanceTimersByTimeAsync(0);
    expect(stored.size).toBe(0);
    docs.getState().edit("a.txt", "y");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(stored.size).toBe(1);
    void docs.getState().requestClose(["a.txt"]);
    await docs.getState().answerClose("discard");
    await vi.advanceTimersByTimeAsync(0);
    expect(stored.size).toBe(0);
  });

  it("keeps untitled documents too, keyed by their title", async () => {
    const { docs, stored } = setup();
    docs.getState().newUntitled();
    docs.getState().edit(D.untitledId(1), "draft text");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(stored.get("untitled:Untitled-1")).toMatchObject({
      kind: "untitled",
      path: null,
      root: null,
      title: "Untitled-1",
      text: "draft text",
      baseline: null,
    });
    expect(draftKey(docs.getState().docs[0]!)).toBe("untitled:Untitled-1");
  });

  it("writes nothing while the setting is off; turned on, the unsaved documents are kept", async () => {
    const { docs, services, keeper, stored } = setup({ enabled: false });
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "x");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS * 3);
    expect(services.write).not.toHaveBeenCalled();
    await keeper.flush();
    expect(services.write).not.toHaveBeenCalled();
    keeper.setEnabled(true);
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(stored.get("file:project:a.txt")?.text).toBe("x");
    keeper.setEnabled(false);
    docs.getState().edit("a.txt", "y");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(services.write).toHaveBeenCalledTimes(1);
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
    // Nothing more is written after that.
    docs.getState().edit("a.txt", "later");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(services.write).toHaveBeenCalledTimes(1);
  });

  it("a write that fails is said once", async () => {
    const { docs, services, notify } = setup();
    services.write.mockRejectedValue(new IpcError("Io", "disk full"));
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "x");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    docs.getState().edit("a.txt", "xy");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(services.write).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("Could not keep a draft of a.txt: disk full", "error");
  });
});

describe("draft recovery (J12, D-144)", () => {
  const fileDraft = (text: string, baseline: Baseline | null): Draft => ({
    key: "file:project:a.txt",
    kind: "file",
    path: "a.txt",
    root: "project",
    title: "a.txt",
    text,
    baseline,
    savedMs: 1,
  });

  it("offers the drafts of an earlier session; Restore opens the file with the draft as unsaved changes", async () => {
    const { docs, stored, keeper, notify, doc, disk } = setup({ enabled: false });
    stored.set("file:project:a.txt", fileDraft("one, edited", base("one")));
    await keeper.offer();
    expect(keeper.store.getState().recovery.map((d) => d.key)).toEqual(["file:project:a.txt"]);
    await keeper.store.getState().restore("file:project:a.txt");
    expect(keeper.store.getState().recovery).toEqual([]);
    expect(docs.getState().activeId).toBe("a.txt");
    expect(doc("a.txt")!.text).toBe("one, edited");
    // The file itself is not written.
    expect(disk["a.txt"]).toBe("one");
    expect(notify).toHaveBeenLastCalledWith(
      "Restored the draft of a.txt as unsaved changes; Save writes it.",
    );
    // The draft is this session's now: saved → deleted, even with the setting off.
    await docs.getState().save("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    expect(stored.size).toBe(0);
  });

  it("says when the file changed on disk since the draft was made", async () => {
    const { stored, keeper, notify, doc } = setup({ files: { "a.txt": "changed by someone" } });
    stored.set("file:project:a.txt", fileDraft("mine", base("one")));
    await keeper.offer();
    await keeper.store.getState().restore("file:project:a.txt");
    expect(doc("a.txt")!.text).toBe("mine");
    expect(notify.mock.calls.at(-1)![0]).toContain(
      "The file changed on disk since the draft was made",
    );
    // The comparison with the disk opens (T-INV-65, DOC-17).
    expect(doc("a.txt")!.compare).toBe(true);
  });

  it("Discard deletes the draft; a draft whose file is gone is restored into an untitled document", async () => {
    const { docs, stored, keeper, notify } = setup({ enabled: true });
    stored.set("file:project:a.txt", fileDraft("x", base("one")));
    stored.set("file:project:gone.txt", {
      ...fileDraft("kept text", base("g")),
      key: "file:project:gone.txt",
      path: "gone.txt",
      title: "gone.txt",
    });
    await keeper.offer();
    await keeper.store.getState().discard("file:project:a.txt");
    expect(stored.has("file:project:a.txt")).toBe(false);
    await keeper.store.getState().restore("file:project:gone.txt");
    const untitled = docs.getState().docs.find((d) => d.kind === "untitled")!;
    expect(D.currentText(untitled)).toBe("kept text");
    expect(notify.mock.calls.at(-1)![0]).toContain("gone.txt could not be opened");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    // The old key goes; the text is kept under the untitled document's key.
    expect(stored.has("file:project:gone.txt")).toBe(false);
    expect(stored.get("untitled:Untitled-1")?.text).toBe("kept text");
  });

  it("restores an untitled draft as a new untitled document", async () => {
    const { docs, stored, keeper } = setup({ enabled: false });
    stored.set("untitled:Untitled-3", {
      key: "untitled:Untitled-3",
      kind: "untitled",
      path: null,
      root: null,
      title: "Untitled-3",
      text: "notes",
      baseline: null,
      savedMs: 1,
    });
    await keeper.offer();
    await keeper.store.getState().restore("untitled:Untitled-3");
    const untitled = docs.getState().docs.find((d) => d.kind === "untitled")!;
    expect(untitled.title).toBe("Untitled-1");
    expect(D.currentText(untitled)).toBe("notes");
    await vi.advanceTimersByTimeAsync(0);
    expect(stored.has("untitled:Untitled-3")).toBe(false);
  });

  it("never overwrites an offered draft with this session's document of the same key (PR-B-01)", async () => {
    const { docs, stored, keeper } = setup({ enabled: true });
    const old: Draft = {
      key: "untitled:Untitled-1",
      kind: "untitled",
      path: null,
      root: null,
      title: "Untitled-1",
      text: "from the crash",
      baseline: null,
      savedMs: 1,
    };
    stored.set(old.key, old);
    await keeper.offer();
    // The card is not answered yet; a new document gets the same title and is typed into.
    docs.getState().newUntitled();
    docs.getState().edit(docs.getState().activeId!, "typed now");
    expect(draftKey(docs.getState().docs[0]!)).toBe("untitled:Untitled-1");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    // Both texts are kept: the earlier draft under a key of its own, which the card now offers.
    expect(stored.get("untitled:Untitled-1")?.text).toBe("typed now");
    expect(stored.get("earlier:1:untitled:Untitled-1")?.text).toBe("from the crash");
    expect(keeper.store.getState().recovery.map((d) => d.key)).toEqual([
      "earlier:1:untitled:Untitled-1",
    ]);
    // A confirmed close without saving deletes this session's draft only: the earlier one is offered next time.
    await keeper.discardWritten();
    expect([...stored.keys()]).toEqual(["earlier:1:untitled:Untitled-1"]);
  });

  it("an offered draft survives a save of the same file; Restore and Discard use its new key", async () => {
    const { docs, stored, keeper, doc } = setup({ enabled: true });
    stored.set("file:project:a.txt", fileDraft("from the crash", base("one")));
    await keeper.offer();
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "typed now");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(stored.get("file:project:a.txt")?.text).toBe("typed now");
    // Saved: this session's draft goes; the earlier one stays.
    await docs.getState().save("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    expect([...stored.keys()]).toEqual(["earlier:1:file:project:a.txt"]);
    await keeper.store.getState().restore("earlier:1:file:project:a.txt");
    expect(doc("a.txt")!.text).toBe("from the crash");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect([...stored.keys()]).toEqual(["file:project:a.txt"]);
    expect(stored.get("file:project:a.txt")?.text).toBe("from the crash");
  });

  it("a draft that cannot be set aside is not written over", async () => {
    const { docs, stored, keeper, services, notify } = setup({ enabled: true });
    stored.set("file:project:a.txt", fileDraft("from the crash", base("one")));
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

  it("never replaces unsaved changes in an open tab of the file", async () => {
    const { docs, stored, keeper, doc, notify } = setup({ enabled: false });
    docs.getState().open("a.txt");
    await vi.advanceTimersByTimeAsync(0);
    docs.getState().edit("a.txt", "typed now");
    stored.set("file:project:a.txt", fileDraft("from the draft", base("one")));
    // Offered although the key is open: it is not this session's draft... but the tab is dirty, so not offered.
    await keeper.offer();
    expect(keeper.store.getState().recovery).toEqual([]);
    keeper.store.setState({ recovery: [fileDraft("from the draft", base("one"))] });
    await keeper.store.getState().restore("file:project:a.txt");
    expect(doc("a.txt")!.text).toBe("typed now");
    expect(keeper.store.getState().recovery).toHaveLength(1);
    expect(notify.mock.calls.at(-1)![0]).toContain("has unsaved changes already");
  });
});
