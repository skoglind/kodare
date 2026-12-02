import { describe, expect, it, vi } from "vitest";
import type { AiwsStatus, SettingsLoaded } from "../ipc/types";
import type { DocumentsStoreApi } from "../state/documentsStore";
import { createProjectSession } from "./projectSession";
import { createSettingsReload } from "./settingsReload";

const status = (path: string, previous: AiwsStatus["previous"] = null): AiwsStatus => ({
  configured: path,
  source: "project",
  path: `/p/${path}`,
  wirePath: path,
  homePath: null,
  insideRoot: true,
  state: "missing",
  needsConfirmation: false,
  caution: null,
  owner: null,
  previous,
  heldBy: null,
});

const loaded = {
  settings: { explorer: { exclude: [] }, terminal: { fontSize: 14, scrollback: 1000 } },
  notices: [],
} as unknown as SettingsLoaded;

function setup(aiwsStatus: (id: string) => Promise<AiwsStatus>) {
  const session = createProjectSession("p1", {} as DocumentsStoreApi);
  const notify = vi.fn();
  const reload = createSettingsReload({
    ipc: { settingsLoad: vi.fn(async () => loaded), aiwsStatus: vi.fn(aiwsStatus) },
    store: { getState: () => ({ projects: [] }) } as never,
    terminalSettings: { getState: () => ({}), setState: vi.fn() } as never,
    fontSize: { pending: () => false, loaded: vi.fn() },
    session: (id) => (id === "p1" ? session : undefined),
    sessions: () => [session],
    notify,
    relist: vi.fn(),
  });
  return { session, reload, notify };
}

describe("settings reload and the AI workspace (T-M5-04)", () => {
  it("re-resolves the AI workspace on each project read and hands the status to the session's listeners", async () => {
    const answers = [
      status("workspace"),
      status("ai", { path: "/p/workspace", state: "ok", entries: 2 }),
    ];
    const { session, reload, notify } = setup(async () => answers.shift()!);
    const seen: AiwsStatus[] = [];
    session.aiwsStatus.add((s) => seen.push(s));
    await reload.checkProject("p1");
    expect(session.aiws?.path).toBe("/p/workspace");
    // A hand edit of the settings file: the reload asks again, and the previous location comes with the answer.
    await reload.checkProject("p1");
    expect(session.aiws?.path).toBe("/p/ai");
    expect(session.aiws?.previous).toEqual({ path: "/p/workspace", state: "ok", entries: 2 });
    expect(seen.map((s) => s.path)).toEqual(["/p/workspace", "/p/ai"]);
    expect(notify).not.toHaveBeenCalled();
  });

  it("ignores an older answer and keeps the last status when asking fails", async () => {
    const pending: ((s: AiwsStatus) => void)[] = [];
    let fail = false;
    const { session, reload } = setup(() =>
      fail ? Promise.reject(new Error("gone")) : new Promise((r) => pending.push(r)),
    );
    const first = reload.checkProject("p1");
    const second = reload.checkProject("p1");
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[1]!(status("new"));
    pending[0]!(status("old"));
    await Promise.all([first, second]);
    expect(session.aiws?.path).toBe("/p/new");
    fail = true;
    await reload.checkProject("p1");
    expect(session.aiws?.path).toBe("/p/new");
  });
});
