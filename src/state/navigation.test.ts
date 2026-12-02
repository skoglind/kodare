import { describe, expect, it, vi } from "vitest";
import { createDocumentsStore } from "./documentsStore";
import { createNavigation } from "./navigation";
import { createProjectStore } from "./projectStore";
import { FakeBackend } from "../test/fixtures";

async function setup(stat: (path: string) => Promise<unknown>) {
  const store = createProjectStore(new FakeBackend());
  const id = (await store.getState().open("/w/a"))!;
  store
    .getState()
    .updateLayout(id, (l) => ({ ...l, explorerVisible: false, documentsVisible: false }));
  const docs = createDocumentsStore(
    id,
    {
      fsReadFile: vi.fn(async () => ({ kind: "text", text: "x", editable: true, baseline: null })),
      fsWriteFile: vi.fn(),
    } as never,
    vi.fn(),
  );
  const notify = vi.fn();
  const reveal = vi.fn();
  let open = true;
  const nav = createNavigation({
    ipc: { fsStat: vi.fn(async (_id: string, path: string) => stat(path)) } as never,
    store,
    documents: () => (open ? docs : undefined),
    notify,
    reveal,
  });
  const layout = () => store.getState().projects[0]!.state.layout;
  return { id, nav, docs, notify, reveal, layout, close: () => (open = false) };
}

describe("navigation.openAt (F-M3-A-02, F-T-M4-01-06)", () => {
  it("Ctrl+P: both panels shown, opened, revealed", async () => {
    const s = await setup(async () => ({}));
    expect(await s.nav.openAt(s.id, "a.md", { reveal: true })).toBe(true);
    expect([s.layout().explorerVisible, s.layout().documentsVisible]).toEqual([true, true]);
    expect(s.docs.getState().activeId).toBe("a.md");
    expect(s.reveal).toHaveBeenCalledWith(s.id, "a.md");
  });

  it("opens as a preview when asked: the next preview replaces it (D-056)", async () => {
    const s = await setup(async () => ({}));
    await s.nav.openAt(s.id, "a.md", { preview: true });
    await s.nav.openAt(s.id, "b.md", { preview: true, goto: { line: 1 } });
    expect(s.docs.getState().docs.map((d) => [d.id, d.preview])).toEqual([["b.md", true]]);
  });

  it("a search hit: Documents shown, the Explorer left as it is, nothing revealed", async () => {
    const s = await setup(async () => ({}));
    expect(await s.nav.openAt(s.id, "a.md", { goto: { line: 2 } })).toBe(true);
    expect([s.layout().explorerVisible, s.layout().documentsVisible]).toEqual([false, true]);
    expect(s.reveal).not.toHaveBeenCalled();
    expect(s.docs.getState().docs[0]!.goto).toEqual({ line: 2 });
  });

  it("a missing file, another error, a project closed during the check", async () => {
    const gone = await setup(async () => {
      throw { kind: "NotFound", message: "x" };
    });
    expect(await gone.nav.openAt(gone.id, "a.md")).toBe(false);
    expect(gone.notify).toHaveBeenCalledWith("File no longer exists: a.md");
    const io = await setup(async () => {
      throw { kind: "Io", message: "a.md: Permission denied (os error 13)" };
    });
    expect(await io.nav.openAt(io.id, "a.md")).toBe(false);
    // The path named once (F-T-M4-07-02).
    expect(io.notify).toHaveBeenCalledWith("Could not open a.md: Permission denied (os error 13)");
    const closed = await setup(async () => ({}));
    closed.close();
    expect(await closed.nav.openAt(closed.id, "a.md", { reveal: true })).toBe(false);
    expect(closed.layout().documentsVisible).toBe(false);
    expect(closed.docs.getState().docs).toHaveLength(0);
  });
});
