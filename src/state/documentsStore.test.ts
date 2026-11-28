// T-M3-07 — documents store: loading, saving, Save / Discard / Cancel (AC-M3-16, -17, -43).
import { describe, expect, it, vi } from "vitest";
import { IpcError, type Baseline, type FileContent, type WriteOutcome } from "../ipc/types";
import * as D from "./documents";
import { untitledId } from "./documents";
import { createDocumentsStore } from "./documentsStore";

const base = (size: number): Baseline => ({ mtimeNs: String(size), size, sha256: `h${size}` });

function setup(files: Record<string, string> = { "a.txt": "one", "b.txt": "two" }) {
  const disk = { ...files };
  const fsReadFile = vi.fn(async (_id: string, path: string): Promise<FileContent> => {
    const text = disk[path];
    if (text === undefined) throw new IpcError("NotFound", `${path} does not exist`);
    return { kind: "text", text, editable: true, baseline: base(text.length) };
  });
  const fsWriteFile = vi.fn(
    async (
      _id: string,
      path: string,
      content: string,
      expected: Baseline | null,
    ): Promise<WriteOutcome> => {
      const now = disk[path];
      if (
        expected === null ? now !== undefined : now === undefined || now.length !== expected.size
      ) {
        return { kind: "conflict", current: now === undefined ? null : base(now.length) };
      }
      disk[path] = content;
      return { kind: "saved", baseline: base(content.length) };
    },
  );
  const notify = vi.fn();
  const created: string[] = [];
  const store = createDocumentsStore("p1", { fsReadFile, fsWriteFile }, notify, {
    onCreated: (p) => created.push(p),
  });
  const doc = (id: string) => store.getState().docs.find((d) => d.id === id);
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { store, disk, fsReadFile, fsWriteFile, notify, doc, flush, created };
}

describe("documents store", () => {
  it("loads a file once and keeps its tab (AC-M3-16)", async () => {
    const { store, fsReadFile, doc, flush } = setup();
    store.getState().open("a.txt");
    store.getState().open("a.txt");
    await flush();
    expect(fsReadFile).toHaveBeenCalledTimes(1);
    expect(doc("a.txt")!.load).toMatchObject({ status: "loaded" });
    store.getState().open("missing.txt");
    await flush();
    expect(doc("missing.txt")!.load).toEqual({
      status: "error",
      message: "missing.txt does not exist",
    });
  });

  it("saves with the baseline; a file changed on disk is not overwritten", async () => {
    const { store, disk, fsWriteFile, notify, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    store.getState().edit("a.txt", "one!");
    expect(await store.getState().save("a.txt")).toBe("saved");
    expect(fsWriteFile).toHaveBeenLastCalledWith("p1", "a.txt", "one!", base(3), false);
    expect(disk["a.txt"]).toBe("one!");
    expect(doc("a.txt")!.text).toBeNull();
    disk["a.txt"] = "changed by claude";
    store.getState().edit("a.txt", "mine");
    expect(await store.getState().save("a.txt")).toBe("conflict");
    expect(disk["a.txt"]).toBe("changed by claude");
    // The tab enters the conflict state with the disk version (AC-M4-04, -05); a second Save is blocked.
    await flush();
    expect(doc("a.txt")!.sync).toMatchObject({
      kind: "conflict",
      disk: { text: "changed by claude" },
    });
    expect(doc("a.txt")!.text).toBe("mine");
    expect(await store.getState().save("a.txt")).toBe("conflict");
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("changed on disk"));
    expect(disk["a.txt"]).toBe("changed by claude");
  });

  it("closing a dirty tab asks; Discard closes, Cancel keeps, Save saves then closes (AC-M3-17)", async () => {
    const { store, disk, doc, flush } = setup();
    store.getState().open("a.txt");
    store.getState().open("b.txt");
    await flush();
    store.getState().edit("a.txt", "dirty");
    store.getState().requestClose(["b.txt"]); // clean: closes at once
    expect(doc("b.txt")).toBeUndefined();
    store.getState().requestClose(["a.txt"]);
    expect(store.getState().pendingClose).toEqual({ queue: ["a.txt"] });
    await store.getState().answerClose("cancel");
    expect(store.getState().pendingClose).toBeNull();
    expect(doc("a.txt")).toBeDefined();
    store.getState().requestClose(["a.txt"]);
    await store.getState().answerClose("save");
    expect(disk["a.txt"]).toBe("dirty");
    expect(doc("a.txt")).toBeUndefined();
  });

  it("'Close others' asks about each dirty tab in turn", async () => {
    const { store, doc, flush } = setup({ "a.txt": "a", "b.txt": "b", "c.txt": "c" });
    for (const p of ["a.txt", "b.txt", "c.txt"]) store.getState().open(p);
    await flush();
    store.getState().edit("a.txt", "a!");
    store.getState().edit("c.txt", "c!");
    store.getState().requestClose(["a.txt", "c.txt"]);
    expect(store.getState().pendingClose?.queue[0]).toBe("a.txt");
    await store.getState().answerClose("discard");
    expect(store.getState().pendingClose?.queue[0]).toBe("c.txt");
    await store.getState().answerClose("discard");
    expect(store.getState().docs.map((d) => d.id)).toEqual(["b.txt"]);
    expect(doc("b.txt")).toBeDefined();
  });

  it("an untitled document is saved through the dialog, create-only, and bound (AC-M3-43)", async () => {
    const { store, disk, doc } = setup({ "taken.md": "x" });
    store.getState().newUntitled();
    store.getState().edit(untitledId(1), "# Notes");
    expect(await store.getState().save(untitledId(1))).toBe("needsPath");
    expect(store.getState().saveAs).toBe(untitledId(1));
    expect(await store.getState().saveUntitledAs(untitledId(1), "taken.md")).toBe("exists");
    expect(disk["taken.md"]).toBe("x");
    expect(await store.getState().saveUntitledAs(untitledId(1), "notes.md")).toBe("saved");
    expect(disk["notes.md"]).toBe("# Notes");
    expect(store.getState().saveAs).toBeNull();
    expect(doc("notes.md")).toMatchObject({
      kind: "file",
      title: "notes.md",
      mode: "edit",
      text: null,
    });
  });

  it("closing a dirty untitled tab: Save opens the dialog; Cancel there keeps the document", async () => {
    const { store, doc } = setup({});
    store.getState().newUntitled();
    store.getState().edit(untitledId(1), "draft");
    store.getState().requestClose([untitledId(1)]);
    await store.getState().answerClose("save");
    expect(store.getState().saveAs).toBe(untitledId(1));
    store.getState().cancelSaveAs();
    expect(store.getState().pendingClose).toBeNull();
    expect(doc(untitledId(1))!.text).toBe("draft");
    // Saving from the close question closes the tab after the dialog.
    store.getState().requestClose([untitledId(1)]);
    await store.getState().answerClose("save");
    expect(await store.getState().saveUntitledAs(untitledId(1), "draft.txt")).toBe("saved");
    expect(store.getState().docs).toEqual([]);
    expect(store.getState().pendingClose).toBeNull();
  });
});

describe("documents store, review fixes (T-M3-07)", () => {
  it("resolves a close request: true when everything closed, false when cancelled (F-T-M3-07-01)", async () => {
    const { store, flush } = setup();
    store.getState().open("a.txt");
    store.getState().open("b.txt");
    await flush();
    store.getState().edit("a.txt", "dirty");
    const first = store.getState().requestClose(["a.txt", "b.txt"]);
    await store.getState().answerClose("cancel");
    expect(await first).toBe(false);
    const second = store.getState().requestClose(["a.txt", "b.txt"]);
    await store.getState().answerClose("discard");
    expect(await second).toBe(true);
    expect(store.getState().docs).toEqual([]);
  });

  it("one save at a time; a double Save in the close question neither conflicts nor aborts (F-T-M3-07-03)", async () => {
    const { store, fsWriteFile, notify, flush } = setup({ "a.txt": "a", "b.txt": "b" });
    store.getState().open("a.txt");
    store.getState().open("b.txt");
    await flush();
    store.getState().edit("a.txt", "a!");
    store.getState().edit("b.txt", "b!");
    void store.getState().requestClose(["a.txt", "b.txt"]);
    await Promise.all([store.getState().answerClose("save"), store.getState().answerClose("save")]);
    expect(fsWriteFile).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
    expect(store.getState().pendingClose?.queue).toEqual(["b.txt"]);
  });

  it("saves only dirty editable text (F-T-M3-07-10)", async () => {
    const { store, fsWriteFile, flush } = setup();
    store.getState().open("a.txt");
    store.getState().open("missing.txt");
    await flush();
    expect(await store.getState().save("a.txt")).toBe("unchanged");
    expect(await store.getState().save("missing.txt")).toBe("unchanged");
    expect(fsWriteFile).not.toHaveBeenCalled();
  });

  it("a read for a renamed tab still arrives; a pending close follows the rename (F-T-M3-07-04)", async () => {
    const { store, doc, flush } = setup();
    store.getState().open("a.txt");
    store.getState().pathMoved("a.txt", "renamed.txt");
    await flush();
    expect(doc("renamed.txt")!.load).toMatchObject({ status: "loaded" });
    store.getState().edit("renamed.txt", "x");
    void store.getState().requestClose(["renamed.txt"]);
    store.getState().pathMoved("renamed.txt", "again.txt");
    expect(store.getState().pendingClose?.queue).toEqual(["again.txt"]);
    await store.getState().answerClose("discard");
    expect(store.getState().docs).toEqual([]);
  });

  it("a save-as never replaces a dirty tab of that file; typing during the write is kept (F-T-M3-07-05, -11)", async () => {
    const { store, disk, fsWriteFile, doc, flush, created } = setup();
    store.getState().open("a.txt");
    await flush();
    store.getState().edit("a.txt", "unsaved");
    delete disk["a.txt"]; // removed on disk, the tab still has edits
    store.getState().newUntitled();
    store.getState().edit(untitledId(1), "new");
    expect(await store.getState().saveUntitledAs(untitledId(1), "a.txt")).toBe("openDirty");
    expect(fsWriteFile).not.toHaveBeenCalled();
    expect(doc("a.txt")!.text).toBe("unsaved");

    let release!: () => void;
    fsWriteFile.mockImplementationOnce(async (_i, path, content) => {
      await new Promise<void>((r) => (release = r));
      disk[path] = content;
      return { kind: "saved", baseline: base(content.length) };
    });
    const saving = store.getState().saveUntitledAs(untitledId(1), "b2.txt");
    store.getState().edit(untitledId(1), "newer");
    release();
    expect(await saving).toBe("saved");
    expect(disk["b2.txt"]).toBe("new");
    expect(doc("b2.txt")!.text).toBe("newer");
    expect(created).toEqual(["b2.txt"]);
    expect(store.getState().focusRequest).toBe("b2.txt");
  });

  it("requests focus for a new untitled document (F-T-M3-07-09)", () => {
    const { store } = setup();
    store.getState().newUntitled();
    expect(store.getState().focusRequest).toBe(untitledId(1));
    store.getState().focusDone();
    expect(store.getState().focusRequest).toBeNull();
  });
});

describe("review fixes (M3 milestone)", () => {
  it("a rename across types reads the file again: image → text (F-M3-R-03)", async () => {
    const reads: [string, boolean][] = [];
    const ipc = {
      fsReadFile: vi.fn(async (_id: string, path: string, asText = false) => {
        reads.push([path, asText]);
        return path.endsWith(".png")
          ? ({ kind: "image", mime: "image/png", size: 3 } as const)
          : ({
              kind: "text",
              text: "x",
              editable: true,
              baseline: { mtimeNs: "1", size: 1, sha256: "" },
            } as const);
      }),
      fsWriteFile: vi.fn(),
    };
    const store = createDocumentsStore("p1", ipc as never, vi.fn());
    store.getState().open("logo.png");
    await vi.waitFor(() => expect(store.getState().docs[0]!.load.status).toBe("loaded"));
    store.getState().pathMoved("logo.png", "logo.txt");
    await vi.waitFor(() => {
      const d = store.getState().docs[0]!;
      expect(d.load.status === "loaded" && d.load.content.kind).toBe("text");
    });
    expect(reads.map((r) => r[0])).toEqual(["logo.png", "logo.txt"]);
  });

  it("a line opened in a Markdown tab in Raw switches it to Edit (F-M3-R-04)", () => {
    let m = D.openFile(D.EMPTY_DOCUMENTS, "a.md", { mode: "raw" });
    m = D.openFile(m, "a.md", { goto: { line: 3 } });
    expect(m.docs[0]!.mode).toBe("edit");
    let t = D.openFile(D.EMPTY_DOCUMENTS, "a.ts", { mode: "edit" });
    t = D.openFile(t, "a.ts", { goto: { line: 3 } });
    expect(t.docs[0]!.mode).toBe("edit");
  });

  it("a save that overlaps a rename still records its baseline (F-M3-Q-06)", async () => {
    let finish: (v: unknown) => void = () => undefined;
    const ipc = {
      fsReadFile: vi.fn(async () => ({
        kind: "text",
        text: "a",
        editable: true,
        baseline: { mtimeNs: "1", size: 1, sha256: "" },
      })),
      fsWriteFile: vi.fn(() => new Promise((r) => (finish = r))),
    };
    const store = createDocumentsStore("p1", ipc as never, vi.fn());
    store.getState().open("a.txt");
    await vi.waitFor(() => expect(store.getState().docs[0]!.load.status).toBe("loaded"));
    store.getState().edit("a.txt", "ab");
    const saving = store.getState().save("a.txt");
    store.getState().pathMoved("a.txt", "b.txt");
    finish({ kind: "saved", baseline: { mtimeNs: "2", size: 2, sha256: "" } });
    expect(await saving).toBe("saved");
    const d = store.getState().docs[0]!;
    expect(d.id).toBe("b.txt");
    expect(D.isDirty(d)).toBe(false);
  });

  it("Save in the close question waits for a save already running (F-M3-Q-07)", async () => {
    let finish: (v: unknown) => void = () => undefined;
    const ipc = {
      fsReadFile: vi.fn(async () => ({
        kind: "text",
        text: "a",
        editable: true,
        baseline: { mtimeNs: "1", size: 1, sha256: "" },
      })),
      fsWriteFile: vi.fn(() => new Promise((r) => (finish = r))),
    };
    const store = createDocumentsStore("p1", ipc as never, vi.fn());
    store.getState().open("a.txt");
    await vi.waitFor(() => expect(store.getState().docs[0]!.load.status).toBe("loaded"));
    store.getState().edit("a.txt", "ab");
    const first = store.getState().save("a.txt"); // Ctrl+S
    const closing = store.getState().requestClose(["a.txt"]);
    const answered = store.getState().answerClose("save");
    finish({ kind: "saved", baseline: { mtimeNs: "2", size: 2, sha256: "" } });
    await first;
    await answered;
    expect(await closing).toBe(true);
    expect(store.getState().docs).toHaveLength(0);
  });
});

describe("file sync in the store (T-M4-04 review)", () => {
  const deferred = () => {
    let resolve: (c: FileContent) => void = () => undefined;
    const promise = new Promise<FileContent>((r) => (resolve = r));
    return { promise, resolve };
  };
  const textOf = (t: string): FileContent => ({
    kind: "text",
    text: t,
    editable: true,
    baseline: base(t.length),
  });

  it("the newest check wins; a check overtaken by the user's own save is dropped (F-T-M4-04-03)", async () => {
    const { store, fsReadFile, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    const slow = deferred();
    fsReadFile.mockImplementationOnce(() => slow.promise);
    store.getState().checkDisk(["a.txt"]);
    store.getState().edit("a.txt", "mine");
    expect(await store.getState().save("a.txt")).toBe("saved");
    store.getState().edit("a.txt", "mine, more");
    slow.resolve(textOf("one")); // read before the save: the old contents
    await flush();
    expect(doc("a.txt")!.sync).toEqual(D.SYNCED);
    expect(doc("a.txt")!.text).toBe("mine, more");
  });

  it("changes during a read cost one more read, not one each (F-M4-R-03)", async () => {
    const { store, fsReadFile, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    const reads = fsReadFile.mock.calls.length;
    const slow = deferred();
    fsReadFile.mockImplementationOnce(() => slow.promise);
    for (let i = 0; i < 10; i++) store.getState().checkDisk(["a.txt"]); // a log growing during a slow read
    expect(fsReadFile.mock.calls.length).toBe(reads + 1);
    slow.resolve(textOf("old"));
    await flush();
    // One more read after it, which sees the newest contents.
    expect(fsReadFile.mock.calls.length).toBe(reads + 2);
    expect(D.currentText(doc("a.txt")!)).toBe("one");
    store.getState().checkDisk(["a.txt"]);
    await flush();
    expect(fsReadFile.mock.calls.length).toBe(reads + 3); // nothing left over
  });

  it("a read for a tab renamed meanwhile is dropped (F-T-M4-04-04)", async () => {
    const { store, fsReadFile, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    const slow = deferred();
    fsReadFile.mockImplementationOnce(() => slow.promise);
    store.getState().checkDisk(["a.txt"]);
    store.getState().pathMoved("a.txt", "c.txt");
    slow.resolve(textOf("something else"));
    await flush();
    expect(doc("c.txt")!.sync).toEqual(D.SYNCED);
    expect(D.currentText(doc("c.txt")!)).toBe("one");
  });

  it("closing a tab whose file was deleted on disk asks first (F-M4-R-07)", async () => {
    const { store, disk, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    delete disk["a.txt"];
    store.getState().checkDisk(["a.txt"]);
    await flush();
    void store.getState().requestClose(["a.txt"]);
    expect(store.getState().pendingClose).toEqual({ queue: ["a.txt"] });
    await store.getState().answerClose("save");
    await flush();
    expect(disk["a.txt"]).toBe("one");
    expect(doc("a.txt")).toBeUndefined();
  });

  it("a file that cannot be read on a check is said once per error, then again after a good read (F-M4-Q-02)", async () => {
    const { store, fsReadFile, notify, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    fsReadFile.mockRejectedValue(new IpcError("Io", "a.txt: permission denied"));
    store.getState().checkDisk(["a.txt"]);
    await flush();
    store.getState().checkDisk(["a.txt"]);
    await flush();
    expect(notify.mock.calls.filter(([t]) => String(t).startsWith("Could not check"))).toEqual([
      ["Could not check a.txt on disk: a.txt: permission denied"],
    ]);
    expect(doc("a.txt")!.sync).toEqual(D.SYNCED); // what it shows stays
    fsReadFile.mockReset();
    fsReadFile.mockResolvedValueOnce({
      kind: "text",
      text: "one",
      editable: true,
      baseline: base(3),
    });
    store.getState().checkDisk(["a.txt"]);
    await flush();
    fsReadFile.mockRejectedValue(new IpcError("Io", "a.txt: permission denied"));
    store.getState().checkDisk(["a.txt"]);
    await flush();
    expect(notify.mock.calls.filter(([t]) => String(t).startsWith("Could not check"))).toHaveLength(
      2,
    );
  });

  it("a reported folder covers the tabs inside it (F-T-M4-04-07)", async () => {
    const { store, disk, doc, flush } = setup({ "dir/a.txt": "one" });
    store.getState().open("dir/a.txt");
    await flush();
    delete disk["dir/a.txt"];
    store.getState().checkDisk(["dir"]);
    await flush();
    expect(doc("dir/a.txt")!.sync).toEqual({ kind: "deleted" });
  });

  it("the reloaded indication ends after Discard mine too, and lasts from the latest reload (F-T-M4-04-05, -14)", async () => {
    vi.useFakeTimers();
    try {
      const { store, disk, doc } = setup();
      store.getState().open("a.txt");
      await vi.advanceTimersByTimeAsync(0);
      disk["a.txt"] = "two";
      store.getState().checkDisk(["a.txt"]);
      await vi.advanceTimersByTimeAsync(1500);
      disk["a.txt"] = "three";
      store.getState().checkDisk(["a.txt"]);
      await vi.advanceTimersByTimeAsync(1000); // 2.5 s after the first, 1 s after the second
      expect(doc("a.txt")!.sync).toEqual({ kind: "reloaded" });
      await vi.advanceTimersByTimeAsync(1100);
      expect(doc("a.txt")!.sync).toEqual(D.SYNCED);
      // Discard mine.
      store.getState().edit("a.txt", "mine");
      disk["a.txt"] = "theirs";
      store.getState().checkDisk(["a.txt"]);
      await vi.advanceTimersByTimeAsync(0);
      store.getState().discardMine("a.txt");
      expect(doc("a.txt")!.sync).toEqual({ kind: "reloaded" });
      await vi.advanceTimersByTimeAsync(2100);
      expect(doc("a.txt")!.sync).toEqual(D.SYNCED);
    } finally {
      vi.useRealTimers();
    }
  });

  it("edits undone during a conflict show the reload for its 2 s only (F-M4-R-04)", async () => {
    vi.useFakeTimers();
    try {
      const { store, disk, doc } = setup();
      store.getState().open("a.txt");
      await vi.advanceTimersByTimeAsync(0);
      store.getState().edit("a.txt", "mine");
      disk["a.txt"] = "theirs";
      store.getState().checkDisk(["a.txt"]);
      await vi.advanceTimersByTimeAsync(0);
      expect(doc("a.txt")!.sync.kind).toBe("conflict");
      store.getState().edit("a.txt", "one"); // undone back to what was read
      expect(doc("a.txt")!.sync).toEqual({ kind: "reloaded" });
      expect(D.currentText(doc("a.txt")!)).toBe("theirs");
      await vi.advanceTimersByTimeAsync(2100);
      expect(doc("a.txt")!.sync).toEqual(D.SYNCED);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keystrokes the view has not handed over become edits before a reload (F-T-M4-04-09)", async () => {
    const { store, disk, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    const key = D.editorKey(doc("a.txt")!);
    store.getState().setFlusher(key, () => store.getState().edit("a.txt", "one, typed"));
    disk["a.txt"] = "theirs";
    store.getState().checkDisk(["a.txt"]);
    await flush();
    expect(doc("a.txt")!.text).toBe("one, typed");
    expect(doc("a.txt")!.sync).toMatchObject({ kind: "conflict" });
    store.getState().setFlusher(key, null);
  });
});

describe("saveMany (T-M9-00, F-M4-A-05)", () => {
  it("saves dirty file tabs in order, waits for a running save, leaves untitled ones to the caller", async () => {
    const { store, disk, doc, flush } = setup({ "a.txt": "one", "b.txt": "two", "c.txt": "three" });
    for (const p of ["a.txt", "b.txt", "c.txt"]) store.getState().open(p);
    await flush();
    store.getState().newUntitled();
    const untitled = store.getState().docs.find((d) => d.kind === "untitled")!;
    store.getState().edit(untitled.id, "new");
    store.getState().edit("a.txt", "one!");
    store.getState().edit("b.txt", "two!");
    // Ctrl+S on b just before: still running when Save all starts.
    const running = store.getState().save("b.txt");
    store.getState().edit("b.txt", "two!!"); // typed during that save
    const results = await store.getState().saveMany(["a.txt", "b.txt", "c.txt", untitled.id, "x"]);
    await running;
    expect(Object.fromEntries(results)).toEqual({
      "a.txt": "saved",
      "b.txt": "saved",
      "c.txt": "unchanged",
      [untitled.id]: "needsPath",
      x: "unchanged",
    });
    expect(disk["a.txt"]).toBe("one!");
    expect(disk["b.txt"]).toBe("two!!");
    expect(doc("b.txt")!.text).toBeNull();
  });

  it("keys file tabs by root and path: the same path in the AI workspace is a tab of its own (T-M5-02)", async () => {
    const disk: Record<string, string> = { "project:a.txt": "project", "aiWorkspace:a.txt": "ai" };
    const key = (path: string, root?: string) => `${root ?? "project"}:${path}`;
    const fsReadFile = vi.fn(
      async (_id: string, path: string, _asText?: boolean, root?: string): Promise<FileContent> => {
        const text = disk[key(path, root)];
        if (text === undefined) throw new IpcError("NotFound", `${path} does not exist`);
        return { kind: "text", text, editable: true, baseline: base(text.length) };
      },
    );
    const fsWriteFile = vi.fn(
      async (
        _id: string,
        path: string,
        content: string,
        _expected: Baseline | null,
        _force: boolean,
        root?: string,
      ): Promise<WriteOutcome> => {
        disk[key(path, root)] = content;
        return { kind: "saved", baseline: base(content.length) };
      },
    );
    const store = createDocumentsStore("p1", { fsReadFile, fsWriteFile }, vi.fn());
    const flush = () => new Promise((r) => setTimeout(r, 0));
    store.getState().open("a.txt");
    store.getState().open("a.txt", { root: "aiWorkspace" });
    store.getState().open("a.txt", { root: "aiWorkspace" }); // activates, no second tab
    await flush();
    const docs = store.getState().docs;
    expect(docs.map((d) => [d.id, d.root, d.title])).toEqual([
      ["a.txt", "project", "a.txt"],
      [D.fileDocId("a.txt", "aiWorkspace"), "aiWorkspace", "a.txt"],
    ]);
    expect(docs.map((d) => D.currentText(d))).toEqual(["project", "ai"]);
    // A project read sends no root; an AI-workspace read sends its root.
    expect(fsReadFile.mock.calls.map((c) => c.slice(1))).toEqual([
      ["a.txt", false],
      ["a.txt", false, "aiWorkspace"],
    ]);
    const ai = D.fileDocId("a.txt", "aiWorkspace");
    store.getState().edit(ai, "ai!");
    expect(await store.getState().save(ai)).toBe("saved");
    expect(fsWriteFile).toHaveBeenLastCalledWith(
      "p1",
      "a.txt",
      "ai!",
      base(2),
      false,
      "aiWorkspace",
    );
    expect(disk).toEqual({ "project:a.txt": "project", "aiWorkspace:a.txt": "ai!" });
    // File sync per root: a change reported for the project does not touch the AI-workspace tab and vice versa.
    disk["aiWorkspace:a.txt"] = "changed";
    store.getState().checkDisk(["a.txt"]);
    await flush();
    expect(D.currentText(store.getState().docs[1]!)).toBe("ai!");
    store.getState().checkDisk(["a.txt"], "aiWorkspace");
    await flush();
    expect(D.currentText(store.getState().docs[1]!)).toBe("changed");
    expect(store.getState().docs[1]!.sync.kind).toBe("reloaded");
    expect(D.currentText(store.getState().docs[0]!)).toBe("project");
    // A rename under one root moves only that root's tab.
    store.getState().pathMoved("a.txt", "b.txt", "aiWorkspace");
    expect(store.getState().docs.map((d) => d.id)).toEqual([
      "a.txt",
      D.fileDocId("b.txt", "aiWorkspace"),
    ]);
    store.getState().pathMoved("a.txt", "c.txt");
    expect(store.getState().docs.map((d) => d.id)).toEqual([
      "c.txt",
      D.fileDocId("b.txt", "aiWorkspace"),
    ]);
  });
});

describe("a failed backup (J15, D-144)", () => {
  it("asks once; Save without backup saves that one time without a backup, Cancel keeps the changes", async () => {
    const { store, disk, fsWriteFile, notify, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    store.getState().edit("a.txt", "one!");
    fsWriteFile.mockRejectedValueOnce(
      new IpcError("BackupFailed", "Kodare could not make a backup of a.txt before saving"),
    );
    expect(await store.getState().save("a.txt")).toBe("failed");
    expect(disk["a.txt"]).toBe("one");
    // Asked in the panel, not as a notice; the tab keeps its changes.
    expect(store.getState().backupFailed).toMatchObject({
      title: "a.txt",
      message: "Kodare could not make a backup of a.txt before saving",
      force: false,
    });
    expect(notify).not.toHaveBeenCalled();
    expect(doc("a.txt")!.text).toBe("one!");
    // Cancel: nothing written, still unsaved.
    store.getState().dismissBackupFailed();
    expect(store.getState().backupFailed).toBeNull();
    expect(doc("a.txt")!.text).toBe("one!");
    // The next Save tries the backup again (not a sticky choice) and fails again: asked again.
    fsWriteFile.mockRejectedValueOnce(new IpcError("BackupFailed", "no space"));
    expect(await store.getState().save("a.txt")).toBe("failed");
    expect(fsWriteFile).toHaveBeenLastCalledWith("p1", "a.txt", "one!", base(3), false);
    // Confirmed: one save with noBackup, against the same baseline.
    expect(await store.getState().saveWithoutBackup()).toBe("saved");
    expect(fsWriteFile).toHaveBeenLastCalledWith(
      "p1",
      "a.txt",
      "one!",
      base(3),
      false,
      "project",
      true,
    );
    expect(disk["a.txt"]).toBe("one!");
    expect(doc("a.txt")!.text).toBeNull();
    expect(store.getState().backupFailed).toBeNull();
    // The next save backs up again.
    store.getState().edit("a.txt", "two");
    expect(await store.getState().save("a.txt")).toBe("saved");
    expect(fsWriteFile).toHaveBeenLastCalledWith("p1", "a.txt", "two", base(4), false);
    // Nothing asked: confirming does nothing.
    expect(await store.getState().saveWithoutBackup()).toBe("unchanged");
  });

  it("after a confirmed overwrite, Save without backup overwrites only the version the user saw (PR-B-03)", async () => {
    const { store, disk, fsWriteFile, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    store.getState().edit("a.txt", "mine");
    // Changed on disk: a conflict; the user chooses to overwrite, and the backup fails.
    disk["a.txt"] = "theirs";
    store.getState().checkDisk(["a.txt"]);
    await flush();
    expect(doc("a.txt")!.sync.kind).toBe("conflict");
    fsWriteFile.mockRejectedValueOnce(new IpcError("BackupFailed", "no space"));
    expect(await store.getState().overwriteDisk("a.txt")).toBe("failed");
    expect(store.getState().backupFailed).toMatchObject({ force: true, overwrites: base(6) });
    // Meanwhile the file changes again: Save without backup does not overwrite that unseen version.
    disk["a.txt"] = "newest!";
    expect(await store.getState().saveWithoutBackup()).toBe("conflict");
    expect(fsWriteFile).toHaveBeenLastCalledWith(
      "p1",
      "a.txt",
      "mine",
      base(6),
      false,
      "project",
      true,
    );
    expect(disk["a.txt"]).toBe("newest!");
    expect(doc("a.txt")!.text).toBe("mine");
  });

  it("after a confirmed overwrite, Save without backup writes when the disk is still what the user saw", async () => {
    const { store, disk, fsWriteFile, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    store.getState().edit("a.txt", "mine");
    disk["a.txt"] = "theirs";
    store.getState().checkDisk(["a.txt"]);
    await flush();
    fsWriteFile.mockRejectedValueOnce(new IpcError("BackupFailed", "no space"));
    expect(await store.getState().overwriteDisk("a.txt")).toBe("failed");
    expect(await store.getState().saveWithoutBackup()).toBe("saved");
    expect(disk["a.txt"]).toBe("mine");
  });

  it("other save errors are said as before", async () => {
    const { store, fsWriteFile, notify, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    store.getState().edit("a.txt", "x");
    fsWriteFile.mockRejectedValueOnce(new IpcError("NotWritable", "a.txt: permission denied"));
    expect(await store.getState().save("a.txt")).toBe("failed");
    expect(store.getState().backupFailed).toBeNull();
    expect(notify).toHaveBeenCalledWith("Could not save a.txt: a.txt: permission denied");
  });
});
