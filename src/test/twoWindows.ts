// Real link, stores and window bootstrap; only the backend is fake, relaying as
// src-tauri/src/documents_window.rs does.
import { vi } from "vitest";
import { createDocumentsWindowLink } from "../documentsWindow/mainLink";
import {
  bootstrapDocumentsWindow,
  type DocumentsWindowIpc,
} from "../documentsWindow/bootstrapDocumentsWindow";
import {
  IpcError,
  type Draft,
  type DocumentsMainEvent,
  type DocumentsWindowEvent,
  type FileStat,
  type SessionStatus,
  type WindowTab,
} from "../ipc/types";
import { createCloseFlow, type CloseAnswer, type CloseQuestion } from "../state/closeFlow";
import { createDocumentsStore, type DocumentsStoreApi } from "../state/documentsStore";
import { createDraftKeeper, NOTHING_KEPT, type DraftKeeper } from "../state/drafts";
import { fakeDisk } from "./fakeDisk";
import { effectiveSettings } from "./settingsFixtures";

export type Channel = "send" | "toMain" | "tabs" | "return" | "returned";
type Fault = "fail" | "drop" | "timeout" | "corrupt";

export const settle = async () => {
  for (let i = 0; i < 3; i++)
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    else await new Promise((r) => setTimeout(r, 0));
};

export function twoWindows(
  options: {
    files?: Record<string, string>;
    keepDrafts?: boolean;
    earlierDrafts?: Draft[];
    /** The window's page listens only after `openWindow`. */
    windowLater?: boolean;
  } = {},
) {
  const { disk, fsReadFile, fsWriteFile } = fakeDisk(
    options.files ?? { "a.txt": "one", "b.txt": "two" },
  );
  const drafts = new Map<string, Draft>(
    (options.earlierDrafts ?? []).map((d) => [`p1\0${d.key}`, d]),
  );
  const notices: string[] = [];
  const projects = [
    { id: "p1", name: "one", root: "/one", agent: "claude" as const },
    { id: "p2", name: "two", root: "/two", agent: "claude" as const },
  ];
  const panelTabs: Record<string, string[]> = {};
  const windowTabs = new Map<string, WindowTab[]>();
  const queued: { projectId: string; body: unknown }[] = [];
  let listening = false;
  let page = 0;
  let draftsAre: "written" | "refused" | "slow" = "written";
  const slowDrafts: (() => void)[] = [];
  const faults = new Map<Channel, { fault: Fault; stays: boolean }>();
  const returns = new Map<number, (docs: unknown[]) => void>();
  let seq = 0;
  let closeAsked = 0;
  let toWindow: (e: DocumentsWindowEvent) => void = () => {};
  let toMain: (e: DocumentsMainEvent) => void = () => {};
  const jobs: SessionStatus[] = [];

  const pass = async <T>(channel: Channel, run: () => T, lost: T): Promise<T> => {
    const { fault, stays } = faults.get(channel) ?? {};
    if (!stays) faults.delete(channel);
    if (fault === "fail") throw new IpcError("Unavailable", `${channel} failed`);
    if (fault === "drop") return lost;
    return run();
  };
  const pushState = () =>
    toWindow({
      kind: "state",
      projects: [...projects],
      active: "p1",
      panelTabs,
      alwaysOnTop: false,
      closeAsked,
    });
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

  const writeDraft = async (id: string, draft: Draft) => {
    if (draftsAre === "refused") throw new IpcError("Io", "disk full");
    if (draftsAre === "slow") await new Promise<void>((r) => slowDrafts.push(r));
    drafts.set(`${id}\0${draft.key}`, draft);
  };

  const windowIpc = {
    settingsLoad: vi.fn(async () => ({
      settings: effectiveSettings({
        documents: { ...effectiveSettings().documents, keepDrafts: options.keepDrafts ?? true },
      }),
      notices: [],
      globalVersion: null,
      projectVersion: null,
      shared: null,
    })),
    fsReadFile,
    fsWriteFile,
    fsEditorConfig: vi.fn(async () => ({ files: [], problems: [] })),
    projectTrustStatus: vi.fn(async () => ({
      trusted: false,
      root: "/p",
      held: false,
      notices: [],
    })),
    draftsWrite: vi.fn(writeDraft),
    draftsDelete: vi.fn(async (id: string, key: string) => void drafts.delete(`${id}\0${key}`)),
    documentsWindowListen: vi.fn(async (on: (e: DocumentsWindowEvent) => void) => {
      toWindow = on;
      listening = true;
      toMain({ kind: "open", open: true });
      pushState();
      for (const m of queued.splice(0)) toWindow({ kind: "message", ...m });
    }),
    documentsWindowWatchListen: vi.fn(async () => {}),
    documentsWindowTabs: vi.fn((projectId: string, tabs: unknown[]) =>
      pass(
        "tabs",
        () => {
          windowTabs.set(projectId, clone(tabs) as WindowTab[]);
          toMain({ kind: "tabs", projectId, tabs: clone(tabs) as WindowTab[] });
        },
        undefined,
      ),
    ),
    documentsWindowToMain: vi.fn((projectId: string, body: unknown) =>
      pass("toMain", () => toMain({ kind: "message", projectId, body: clone(body) }), undefined),
    ),
    documentsWindowReturned: vi.fn((n: number, docs: unknown[]): Promise<boolean> => {
      const corrupt = faults.get("returned")?.fault === "corrupt";
      return pass(
        "returned",
        () => {
          // After the backend's timeout nobody waits any more: the window keeps its documents.
          const sent = corrupt
            ? docs.map((d) => ({ ...(d as object), doc: { id: "bad" } }))
            : clone(docs);
          const waiting = returns.get(n);
          waiting?.(sent);
          returns.delete(n);
          return waiting !== undefined;
        },
        true,
      );
    }),
    documentsWindowOptionsSet: vi.fn(async () => {}),
    documentsWindowClose: vi.fn(async () => {}),
    sideWindowCloseHeard: vi.fn(async () => {}),
    runUnsavedLost: vi.fn(async (_count: number) => {}),
  } satisfies Partial<DocumentsWindowIpc>;
  /** What a page that is gone still asks for has no effect and no answer. */
  const ofPage = (own: number) =>
    new Proxy(windowIpc, {
      get: (ipc, name: keyof typeof windowIpc) =>
        page === own ? ipc[name] : () => new Promise(() => undefined),
    }) as Partial<DocumentsWindowIpc> as DocumentsWindowIpc;
  const startPage = () => bootstrapDocumentsWindow(ofPage(++page));
  let app = options.windowLater ? null : startPage();
  const pageGone = () => {
    page++;
    if (listening) toMain({ kind: "open", open: false });
    listening = false;
    toWindow = () => {};
    for (const projectId of windowTabs.keys()) toMain({ kind: "tabs", projectId, tabs: [] });
    windowTabs.clear();
    closeAsked = 0;
  };

  const stores = new Map<string, DocumentsStoreApi>();
  const mainIpc = {
    documentsWindowOpen: vi.fn(async () => {}),
    documentsWindowSend: vi.fn((projectId: string, body: unknown, focus: boolean | null) =>
      pass(
        "send",
        () => {
          const message = { projectId, body: clone(body) };
          if (listening) toWindow({ kind: "message", ...message });
          else if (focus !== null) queued.push(message);
        },
        undefined,
      ),
    ),
    documentsWindowPanelTabs: vi.fn(async (projectId: string, ids: string[]) => {
      panelTabs[projectId] = ids;
      pushState();
    }),
    documentsWindowMainListen: vi.fn(async (on: (e: DocumentsMainEvent) => void) => {
      toMain = on;
    }),
    documentsWindowReturn: vi.fn(async (projectIds: string[]): Promise<unknown[]> => {
      const timedOut = faults.get("return")?.fault === "timeout";
      return await pass<Promise<unknown[]> | unknown[]>(
        "return",
        () => {
          if (!listening) {
            const mine = queued.filter(
              (m) => projectIds.includes(m.projectId) && (m.body as { doc?: unknown }).doc,
            );
            for (const m of mine) queued.splice(queued.indexOf(m), 1);
            return mine.map((m) => ({
              projectId: m.projectId,
              doc: (m.body as { doc: unknown }).doc,
            }));
          }
          const n = ++seq;
          const answer = new Promise<unknown[]>((r) => returns.set(n, r));
          toWindow({ kind: "return", seq: n, projectIds });
          if (!timedOut) return answer;
          returns.delete(n);
          return Promise.reject(new IpcError("Unavailable", "the window did not hand back"));
        },
        [],
      );
    }),
    fsStat: vi.fn(async (): Promise<FileStat> => ({ kind: "file", size: 1, mtimeNs: "1" })),
  };
  const notify = (text: string) => void notices.push(text);
  const keepers = new Map<string, DraftKeeper>();
  const link = createDocumentsWindowLink({
    ipc: mainIpc,
    documents: (id) => stores.get(id),
    drafts: (id) => keepers.get(id),
    showPanel: () => {},
    windowFilesChanged: () => {},
    notify,
  });
  const panel = (projectId: string): DocumentsStoreApi => {
    let store = stores.get(projectId);
    if (store) return store;
    store = createDocumentsStore(projectId, { fsReadFile, fsWriteFile }, notify, {
      route: (target) => link.route(projectId, target),
    });
    stores.set(projectId, store);
    store.subscribe((now, before) => {
      if (now.docs !== before.docs) link.reportPanel(projectId, now.docs);
    });
    return store;
  };
  const panelKeeper = (projectId: string): DraftKeeper => {
    const known = keepers.get(projectId);
    if (known) return known;
    const keeper = createDraftKeeper({
      projectId,
      docs: panel(projectId),
      services: {
        write: writeDraft,
        list: async (id) => {
          await Promise.resolve();
          const held = (windowTabs.get(id) ?? []).map((t) => t.draft);
          return [...drafts]
            .filter(([k, d]) => k.startsWith(`${id}\0`) && !held.includes(d.key))
            .map(([, d]) => d);
        },
        remove: async (id, key) => void drafts.delete(`${id}\0${key}`),
      },
      enabled: options.keepDrafts ?? true,
      notify,
    });
    keepers.set(projectId, keeper);
    return keeper;
  };

  const closeFlow = createCloseFlow({
    collect: (ids) => link.takeBack(ids),
    projects: () => projects,
    documents: (id) => stores.get(id),
    keep: async (id) => (await keepers.get(id)?.keep()) ?? NOTHING_KEPT,
    show: () => {},
    terminals: async () => jobs.map((s) => ({ ...s, projectId: "p1", role: "claude" as const })),
    notify,
  });

  async function closeProjects(
    projectIds: readonly string[],
    answer: (q: CloseQuestion) => CloseAnswer | Promise<CloseAnswer> = () => "cancel",
  ) {
    const asked: CloseQuestion[] = [];
    let last: CloseQuestion | null = null;
    const stop = closeFlow.store.subscribe((s) => {
      const q = s.question;
      if (!q || q === last) return;
      last = q;
      asked.push(q);
      void Promise.resolve(answer(q)).then((a) => closeFlow.store.getState().answer(a));
    });
    try {
      const go = await closeFlow.confirm(projectIds, {
        window: projectIds.length === projects.length,
      });
      return { go, asked, text: asked.flatMap(questionText) };
    } finally {
      stop();
    }
  }

  for (const p of projects) panelKeeper(p.id);
  void link.start();
  const ready = (async () => {
    await settle();
    pushState();
    await settle();
  })();

  const windowApp = () => {
    if (!app) throw new Error("the window is not open");
    return app;
  };

  return {
    get app() {
      return windowApp();
    },
    disk,
    notices,
    jobs,
    panel,
    panelKeeper,
    link,
    windowIpc,
    ready,
    docs: (projectId: string) => windowApp().storeFor(projectId).getState().docs,
    /** Lost with the first call, unless it stays. */
    fault: (channel: Channel, fault: Fault, stays = false) =>
      void faults.set(channel, { fault, stays }),
    setDrafts(are: typeof draftsAre) {
      draftsAre = are;
      if (are === "written") slowDrafts.splice(0).forEach((go) => go());
    },
    texts: () => [...drafts.values()].map((d) => d.text),
    /** The project closes and opens again under the same page. */
    async reopenInWindow(projectId: string) {
      const was = projects.splice(0);
      projects.push(...was.filter((p) => p.id !== projectId));
      windowTabs.delete(projectId);
      pushState();
      projects.splice(0, projects.length, ...was);
      pushState();
      await settle();
    },
    async openWindow() {
      app = startPage();
      await settle();
    },
    /** Its web process ended and the page is loaded again. */
    async reloadWindow() {
      pageGone();
      app = startPage();
      await settle();
    },
    async typeInWindow(projectId: string, path: string, text: string) {
      const s = windowApp().storeFor(projectId).getState();
      s.open(path, { here: true });
      await settle();
      s.edit(path, text);
      await settle();
    },
    closeWindow() {
      closeAsked++;
      pushState();
      return settle();
    },
    sessionEnd() {
      toWindow({ kind: "sessionEnd" });
      return settle();
    },
    closeProjects,
    allProjects: projects.map((p) => p.id),
  };
}

const questionText = (q: CloseQuestion): string[] =>
  q.kind === "unsaved" || q.kind === "unanswered" ? q.items.map((i) => i.title) : [q.kind];
