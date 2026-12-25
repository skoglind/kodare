import { afterEach, describe, expect, it, vi } from "vitest";
import { IpcError, type Baseline, type FileContent } from "../ipc/types";
import { createDiskCheck } from "./diskCheck";
import * as D from "./documents";
import { flush as settle } from "../test/flush";

const base = (sha: string, size = 3): Baseline => ({ mtimeNs: "1", size, sha256: sha });
const text = (t: string, sha: string): FileContent => ({
  kind: "text",
  text: t,
  editable: true,
  baseline: base(sha, t.length),
});

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  let m = D.EMPTY_DOCUMENTS;
  for (const [i, path] of ["a.txt", "b.txt"].entries())
    m = D.loaded(D.openFile(m, path, { token: i + 1 }), i + 1, text("one", "v1"));
  const reads: {
    path: string;
    known: string | undefined;
    answer(content: FileContent): void;
    fail(e: unknown): void;
  }[] = [];
  const fsReadFile = vi.fn(
    (_id: string, path: string, _text?: boolean, _root?: unknown, known?: string) =>
      new Promise<FileContent>((answer, fail) => reads.push({ path, known, answer, fail })),
  );
  const held = { flush: vi.fn((_key: string): void => undefined) };
  const notify = vi.fn();
  const check = createDiskCheck({
    projectId: "p1",
    ipc: { fsReadFile } as unknown as Parameters<typeof createDiskCheck>[0]["ipc"],
    model: () => m,
    apply: (next) => (m = next),
    flush: (key) => held.flush(key),
    notify,
  });
  const doc = (path: string) => m.docs.find((d) => d.path === path)!;
  const change = (next: (m: D.DocumentsModel) => D.DocumentsModel) => (m = next(m));
  return { check, reads, held, notify, doc, change };
}

describe("the disk check", () => {
  it("a file that keeps changing is read twice within a second, and once more when it has passed", async () => {
    vi.useFakeTimers();
    const { check, reads, doc } = setup();
    for (let n = 0; n < 20; n++) {
      void check.check(["a.txt"]);
      reads.at(-1)!.answer(text(`${n}`, `s${n}`));
      await vi.advanceTimersByTimeAsync(100);
    }
    reads.at(-1)!.answer(text("last", "s"));
    await vi.advanceTimersByTimeAsync(2000);
    reads.at(-1)!.answer(text("last", "s"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.length).toBeLessThanOrEqual(6);
    expect(D.currentText(doc("a.txt"))).toBe("last");
    // What the user asks for is read at once.
    const before = reads.length;
    for (let n = 0; n < 3; n++) {
      void check.recheck(["a.txt"]);
      reads.at(-1)!.answer(text("last", "s"));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(reads).toHaveLength(before + 3);
  });

  it("drops the answer of a check invalidated while it ran, also a file found gone; the next one counts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { check, reads, doc } = setup();
    for (const end of [
      () => reads.at(-1)!.answer(text("stale", "v0")),
      () => reads.at(-1)!.fail(new IpcError("NotFound", "a.txt does not exist")),
    ]) {
      const before = doc("a.txt");
      const done = check.check(["a.txt"]);
      check.invalidate(before.uid);
      end();
      expect(await done).toEqual(new Map());
      expect(doc("a.txt")).toBe(before);
    }
    vi.advanceTimersByTime(1000);
    const next = check.check(["a.txt"]);
    reads.at(-1)!.answer(text("two", "v2"));
    await next;
    expect(D.currentText(doc("a.txt"))).toBe("two");
  });

  it("asks again when the answer is about a version the tab no longer holds", async () => {
    const { check, reads, doc, change } = setup();
    void check.check(["a.txt"]);
    change((m) => D.saved(m, "a.txt", "mine", base("v2", 4)));
    // The backend leaves the text off for the version it was told the tab holds.
    reads[0]!.answer(text("", "v1"));
    await settle();
    expect(D.currentText(doc("a.txt"))).toBe("mine");
    expect(reads[1]).toMatchObject({ path: "a.txt", known: "v2" });
  });
});
