import type { FileWrite } from "../ipc/commands";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IpcError, type EditorConfig, type FileContent, type WriteOutcome } from "../ipc/types";
import * as D from "./documents";
import { untitledId } from "./documents";
import { createDocumentsStore } from "./documentsStore";
import { baselineOf, fakeDisk, textFile } from "../test/fakeDisk";
import { flush } from "../test/flush";

type Ipc = Parameters<typeof createDocumentsStore>[1];

function setup(
  files: Record<string, string> = { "a.txt": "one", "b.txt": "two" },
  over: { [K in keyof Ipc]?: unknown } = {},
  options: Parameters<typeof createDocumentsStore>[3] = {},
) {
  const { disk, fsReadFile, fsWriteFile, failBackups } = fakeDisk(files);
  const notify = vi.fn();
  const created: string[] = [];
  const store = createDocumentsStore("p1", { fsReadFile, fsWriteFile, ...over } as Ipc, notify, {
    onCreated: (p) => created.push(p),
    ...options,
  });
  const doc = (id: string) => store.getState().docs.find((d) => d.id === id);
  return { store, disk, fsReadFile, fsWriteFile, failBackups, notify, doc, flush, created };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("documents store", () => {
  it("saving and closing take what the view still holds, whoever asks", async () => {
    const { store, disk, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    let held = "";
    store.getState().setFlusher(D.editorKey(doc("a.txt")!), () => {
      if (held !== "") store.getState().edit("a.txt", held);
      held = "";
    });
    held = "first";
    expect(await store.getState().save("a.txt")).toBe("saved");
    expect(disk["a.txt"]).toBe("first");
    held = "second";
    expect((await store.getState().saveMany(["a.txt"])).get("a.txt")).toBe("saved");
    expect(disk["a.txt"]).toBe("second");
    held = "third";
    const closed = store.getState().requestClose(["a.txt"]);
    expect(store.getState().pendingClose?.queue).toEqual(["a.txt"]);
    await store.getState().answerClose("cancel");
    expect(await closed).toBe(false);
  });

  it("saves, and never over a file changed on disk since it was read", async () => {
    const { store, disk, notify, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    store.getState().edit("a.txt", "one!");
    expect(await store.getState().save("a.txt")).toBe("saved");
    expect(disk["a.txt"]).toBe("one!");
    expect(doc("a.txt")!.text).toBeNull();
    disk["a.txt"] = "changed by claude";
    store.getState().edit("a.txt", "mine");
    expect(await store.getState().save("a.txt")).toBe("conflict");
    expect(disk["a.txt"]).toBe("changed by claude");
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

  it("closing a dirty tab asks: Cancel keeps it, Save writes it, Discard does not; a clean one closes at once", async () => {
    const { store, disk, doc, flush } = setup();
    const close = (id: string) => store.getState().requestClose([id]);
    store.getState().open("a.txt");
    store.getState().open("b.txt");
    await flush();
    expect(await close("b.txt")).toBe(true);
    store.getState().edit("a.txt", "dirty");
    const cancelled = close("a.txt");
    await store.getState().answerClose("cancel");
    expect(await cancelled).toBe(false);
    expect(doc("a.txt")!.text).toBe("dirty");
    const saved = close("a.txt");
    await store.getState().answerClose("save");
    expect(await saved).toBe(true);
    expect(disk["a.txt"]).toBe("dirty");
    store.getState().open("a.txt");
    await flush();
    store.getState().edit("a.txt", "not wanted");
    const discarded = close("a.txt");
    await store.getState().answerClose("discard");
    expect(await discarded).toBe(true);
    expect(disk["a.txt"]).toBe("dirty");
    expect(store.getState().docs).toEqual([]);
  });

  it("an untitled document is saved through the dialog, create-only, and bound", async () => {
    const { store, disk, doc } = setup({ "taken.md": "x" });
    store.getState().newUntitled();
    store.getState().edit(untitledId(1), "# Notes");
    expect(await store.getState().save(untitledId(1))).toBe("needsPath");
    expect(store.getState().saveAs).toBe(untitledId(1));
    expect(await store.getState().saveAsPath(untitledId(1), "taken.md")).toBe("exists");
    expect(disk["taken.md"]).toBe("x");
    expect(await store.getState().saveAsPath(untitledId(1), "notes.md")).toBe("saved");
    expect(disk["notes.md"]).toBe("# Notes");
    expect(store.getState().saveAs).toBeNull();
    expect(doc("notes.md")).toMatchObject({
      kind: "file",
      title: "notes.md",
      mode: "edit",
      text: null,
    });
  });
});

describe("saves, reads and close questions that overlap", () => {
  it("text that is shown read-only (another encoding, the head of a big file) is never written", async () => {
    const { store, disk, fsReadFile, flush } = setup({ "latin.txt": "h\u00e5" });
    fsReadFile.mockResolvedValue({ ...textFile("h\u00e5"), editable: false } as FileContent);
    store.getState().open("latin.txt");
    await flush();
    store.getState().edit("latin.txt", "changed all the same");
    await store.getState().save("latin.txt");
    await store.getState().saveMany(["latin.txt"]);
    void store.getState().requestClose(["latin.txt"]);
    await store.getState().answerClose("save");
    expect(disk).toEqual({ "latin.txt": "h\u00e5" });
  });

  it("a save-as never replaces a dirty tab of that file; typing during the write is kept", async () => {
    const { store, disk, fsWriteFile, doc, flush, created } = setup();
    store.getState().open("a.txt");
    await flush();
    store.getState().edit("a.txt", "unsaved");
    delete disk["a.txt"]; // removed on disk, the tab still has edits
    store.getState().newUntitled();
    store.getState().edit(untitledId(1), "new");
    expect(await store.getState().saveAsPath(untitledId(1), "a.txt")).toBe("openDirty");
    expect(fsWriteFile).not.toHaveBeenCalled();
    expect(doc("a.txt")!.text).toBe("unsaved");

    let release!: () => void;
    fsWriteFile.mockImplementationOnce(async (_i, path, content) => {
      await new Promise<void>((r) => (release = r));
      disk[path] = content;
      return { kind: "saved", baseline: baselineOf(content) };
    });
    const saving = store.getState().saveAsPath(untitledId(1), "b2.txt");
    store.getState().edit(untitledId(1), "newer");
    release();
    expect(await saving).toBe("saved");
    expect(disk["b2.txt"]).toBe("new");
    expect(doc("b2.txt")!.text).toBe("newer");
    expect(created).toEqual(["b2.txt"]);
    expect(store.getState().focusRequest).toBe("b2.txt");
  });
});

describe("file sync in the store", () => {
  const deferred = () => {
    let resolve: (c: FileContent) => void = () => undefined;
    const promise = new Promise<FileContent>((r) => (resolve = r));
    return { promise, resolve };
  };

  it("the newest check wins; a check overtaken by the user's own save is dropped", async () => {
    const { store, fsReadFile, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    const slow = deferred();
    fsReadFile.mockImplementationOnce(() => slow.promise);
    store.getState().checkDisk(["a.txt"]);
    store.getState().edit("a.txt", "mine");
    expect(await store.getState().save("a.txt")).toBe("saved");
    store.getState().edit("a.txt", "mine, more");
    slow.resolve(textFile("one")); // read before the save: the old contents
    await flush();
    expect(doc("a.txt")!.sync).toEqual(D.SYNCED);
    expect(doc("a.txt")!.text).toBe("mine, more");
  });

  it("keystrokes the view has not handed over become edits before a reload", async () => {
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

describe("saveMany", () => {
  it("saves dirty file tabs in order, waits for a running save, leaves untitled ones to the caller", async () => {
    const { store, disk, doc, flush } = setup({ "a.txt": "one", "b.txt": "two", "c.txt": "three" });
    for (const p of ["a.txt", "b.txt", "c.txt"]) store.getState().open(p);
    await flush();
    store.getState().newUntitled();
    const untitled = store.getState().docs.find((d) => d.kind === "untitled")!;
    store.getState().edit(untitled.id, "new");
    store.getState().edit("a.txt", "one!");
    store.getState().edit("b.txt", "two!");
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

  it("keys file tabs by root and path: the same path in the AI workspace is a tab of its own", async () => {
    const { store, disk, flush } = setup({ "a.txt": "project", "aiWorkspace:a.txt": "ai" });
    const ai = D.fileDocId("a.txt", "aiWorkspace");
    const texts = () => store.getState().docs.map((d) => [d.id, d.root, D.currentText(d)]);
    store.getState().open("a.txt");
    store.getState().open("a.txt", { root: "aiWorkspace" });
    store.getState().open("a.txt", { root: "aiWorkspace" }); // activates, no second tab
    await flush();
    expect(texts()).toEqual([
      ["a.txt", "project", "project"],
      [ai, "aiWorkspace", "ai"],
    ]);
    store.getState().edit(ai, "ai!");
    expect(await store.getState().save(ai)).toBe("saved");
    expect(disk).toEqual({ "a.txt": "project", "aiWorkspace:a.txt": "ai!" });
    disk["aiWorkspace:a.txt"] = "changed";
    store.getState().checkDisk(["a.txt"]);
    await flush();
    expect(texts()[1]![2]).toBe("ai!");
    store.getState().checkDisk(["a.txt"], "aiWorkspace");
    await flush();
    expect(texts().map((t) => t[2])).toEqual(["project", "changed"]);
    store.getState().pathMoved("a.txt", "b.txt", "aiWorkspace");
    store.getState().pathMoved("a.txt", "c.txt");
    expect(texts().map((t) => t[0])).toEqual(["c.txt", D.fileDocId("b.txt", "aiWorkspace")]);
  });
});

describe("a failed backup", () => {
  it("asks; Save without backup saves that one time without one, Cancel keeps the changes", async () => {
    const { store, disk, failBackups, notify, doc, flush } = setup();
    store.getState().open("a.txt");
    await flush();
    store.getState().edit("a.txt", "one!");
    failBackups("Kodare could not make a backup of a.txt before saving");
    expect(await store.getState().save("a.txt")).toBe("failed");
    expect(store.getState().backupFailed).toMatchObject({
      title: "a.txt",
      message: "Kodare could not make a backup of a.txt before saving",
    });
    expect(notify).not.toHaveBeenCalled();
    store.getState().dismissBackupFailed();
    expect(store.getState().backupFailed).toBeNull();
    expect(doc("a.txt")!.text).toBe("one!");
    expect(disk["a.txt"]).toBe("one");
    expect(await store.getState().save("a.txt")).toBe("failed");
    expect(await store.getState().saveWithoutBackup()).toBe("saved");
    expect(disk["a.txt"]).toBe("one!");
    expect(doc("a.txt")!.text).toBeNull();
    store.getState().edit("a.txt", "two");
    expect(await store.getState().save("a.txt")).toBe("failed");
    store.getState().dismissBackupFailed();
    expect(await store.getState().saveWithoutBackup()).toBe("unchanged");
    expect(disk["a.txt"]).toBe("one!");
  });

  it.each([
    ["Overwrite", false],
    ["Overwrite, then Save without backup,", true],
  ])("%s writes over the version the user saw, never over a newer one", async (_, noBackup) => {
    for (const newer of [false, true]) {
      const { store, disk, failBackups, doc, flush } = setup();
      store.getState().open("a.txt");
      await flush();
      store.getState().edit("a.txt", "mine");
      disk["a.txt"] = "theirs";
      store.getState().checkDisk(["a.txt"]);
      await flush();
      expect(doc("a.txt")!.sync.kind).toBe("conflict");
      if (noBackup) {
        failBackups("no space");
        expect(await store.getState().overwriteDisk("a.txt")).toBe("failed");
      }
      if (newer) disk["a.txt"] = "newest";
      const { overwriteDisk, saveWithoutBackup } = store.getState();
      expect(await (noBackup ? saveWithoutBackup() : overwriteDisk("a.txt"))).toBe(
        newer ? "conflict" : "saved",
      );
      expect(disk["a.txt"]).toBe(newer ? "newest" : "mine");
      expect(doc("a.txt")!.text).toBe(newer ? "mine" : null);
    }
  });
});

describe("safety of work", () => {
  it("a failed save stays on the tab with its reason; Save as… writes the text to a new file the tab follows", async () => {
    const { store, disk, fsWriteFile, doc, flush, created } = setup({ "dir/a.txt": "one" });
    store.getState().open("dir/a.txt");
    await flush();
    const uid = doc("dir/a.txt")!.uid;
    store.getState().edit("dir/a.txt", "mine");
    fsWriteFile.mockRejectedValueOnce(new IpcError("NotFound", "dir does not exist"));
    expect(await store.getState().save("dir/a.txt")).toBe("failed");
    expect(doc("dir/a.txt")!.saveError).toBe("dir does not exist");
    expect(store.getState().requestSaveAs("nope")).toBe(false);
    expect(store.getState().requestSaveAs("dir/a.txt")).toBe(true);
    expect(store.getState().saveAs).toBe("dir/a.txt");
    disk["b.txt"] = "two";
    expect(await store.getState().saveAsPath("dir/a.txt", "b.txt")).toBe("exists");
    expect(disk["b.txt"]).toBe("two");
    expect(await store.getState().saveAsPath("dir/a.txt", "kept/a.txt")).toBe("saved");
    expect(disk["kept/a.txt"]).toBe("mine");
    expect(disk["dir/a.txt"]).toBe("one");
    expect(doc("dir/a.txt")).toBeUndefined();
    expect(doc("kept/a.txt")).toMatchObject({ uid, text: null, sync: D.SYNCED });
    expect(doc("kept/a.txt")!.saveError).toBeUndefined();
    expect(store.getState()).toMatchObject({ saveAs: null, focusRequest: "kept/a.txt" });
    expect(created).toEqual(["kept/a.txt"]);
  });
});

describe("whitespace hygiene on save by .editorconfig", () => {
  function withRules(
    config: EditorConfig | null | Error,
    files: Record<string, string> = { "a.txt": "one  \n" },
  ) {
    const editorConfig = vi.fn(async (): Promise<EditorConfig | null> => {
      if (config instanceof Error) throw config;
      return config;
    });
    return { ...setup(files, {}, { editorConfig }), editorConfig };
  }
  const rules: EditorConfig = {
    trimTrailingWhitespace: true,
    insertFinalNewline: true,
    files: [".editorconfig"],
  };

  it("typing during the save stays as an edit on top of the trimmed text", async () => {
    const { store, disk, editorConfig } = withRules(rules);
    store.getState().open("a.txt");
    await vi.waitFor(() => expect(store.getState().docs[0]!.load.status).toBe("loaded"));
    store.getState().edit("a.txt", "x ");
    let release: (() => void) | undefined;
    editorConfig.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (release = r));
      return rules;
    });
    const saving = store.getState().save("a.txt");
    await vi.waitFor(() => expect(release).toBeDefined());
    store.getState().edit("a.txt", "x y");
    release!();
    expect(await saving).toBe("saved");
    expect(disk["a.txt"]).toBe("x\n");
    expect(store.getState().docs[0]!.text).toBe("x y");
  });
});

describe("Save pressed during a save of the same document", () => {
  /** "a" in a.txt, "ab" being written; the disk takes what a write sends when `end` lets it. */
  async function saving(outcome?: () => WriteOutcome) {
    const waiting: (() => void)[] = [];
    let n = 0;
    const fsWriteFile = vi.fn(
      (_id: string, path: string, text: string, _how: FileWrite) =>
        new Promise<WriteOutcome>((done, fail) => {
          const first = n++ === 0;
          waiting.push(() => {
            try {
              const other = first && outcome ? outcome() : null;
              if (other === null) t.disk[path] = text;
              done(other ?? { kind: "saved", baseline: baselineOf(text) });
            } catch (e) {
              fail(e as Error);
            }
          });
        }),
    );
    const t = setup({ "a.txt": "a" }, { fsWriteFile });
    const s = t.store.getState;
    s().open("a.txt");
    await t.flush();
    s().edit("a.txt", "ab");
    const first = s().save("a.txt");
    const end = async () => {
      waiting.shift()?.();
      await t.flush();
    };
    const written = () =>
      fsWriteFile.mock.calls.map(([, path, text, how]) => [path, text, how.expected?.sha256]);
    return { ...t, s, first, end, written };
  }
  /** The path, the text, and the text it was to replace. */
  const FIRST = ["a.txt", "ab", "a"];

  it("is made when that one ends, once, with the text as it is then and against its baseline", async () => {
    const { s, first, end, written, doc } = await saving();
    s().edit("a.txt", "abc");
    const again = [s().save("a.txt"), s().save("a.txt")];
    s().edit("a.txt", "abcd");
    expect(written()).toEqual([FIRST]);
    await end();
    expect(await first).toBe("saved");
    expect(written()).toEqual([FIRST, ["a.txt", "abcd", "ab"]]);
    s().edit("a.txt", "abcde");
    const third = s().save("a.txt");
    await end();
    expect(await Promise.all(again)).toEqual(["saved", "saved"]);
    await end();
    expect(await third).toBe("saved");
    expect(written().slice(2)).toEqual([["a.txt", "abcde", "abcd"]]);
    expect(D.isDirty(doc("a.txt")!)).toBe(false);
  });

  it("is not made after a conflict or a failure, which is said once", async () => {
    const conflict = await saving(() => ({ kind: "conflict", current: baselineOf("theirs") }));
    conflict.s().edit("a.txt", "abc");
    let again = conflict.s().save("a.txt");
    await conflict.end();
    expect([await conflict.first, await again]).toEqual(["conflict", "conflict"]);
    expect(conflict.written()).toEqual([FIRST]);
    expect(conflict.doc("a.txt")!.text).toBe("abc");

    const failed = await saving(() => {
      throw new IpcError("Io", "disk full");
    });
    failed.s().edit("a.txt", "abc");
    again = failed.s().save("a.txt");
    await failed.end();
    expect([await failed.first, await again]).toEqual(["failed", "failed"]);
    expect(failed.written()).toEqual([FIRST]);
    expect(failed.notify).toHaveBeenCalledTimes(1);
    expect(failed.doc("a.txt")).toMatchObject({ text: "abc", saveError: "disk full" });
    void failed.s().save("a.txt");
    expect(failed.written()[1]).toEqual(["a.txt", "abc", "a"]);
  });

  it("follows a rename, and is not made for a tab closed meanwhile, opened again or not", async () => {
    const renamed = await saving();
    renamed.s().edit("a.txt", "abc");
    void renamed.s().save("a.txt");
    renamed.s().pathMoved("a.txt", "b.txt");
    await renamed.end();
    expect(renamed.written()[1]).toEqual(["b.txt", "abc", "ab"]);

    const closed = await saving();
    closed.s().edit("a.txt", "abc");
    const again = closed.s().save("a.txt");
    void closed.s().requestClose(["a.txt"]);
    await closed.s().answerClose("discard");
    closed.s().open("a.txt");
    await closed.flush();
    closed.s().edit("a.txt", "other");
    await closed.end();
    expect(await again).toBe("unchanged");
    expect(closed.written()).toEqual([FIRST]);
  });
});
