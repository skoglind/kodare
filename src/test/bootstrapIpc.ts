import { vi } from "vitest";
import type { Ipc } from "../ipc/commands";
import type {
  AppState,
  Draft,
  EffectiveSettings,
  FormWindow,
  ProjectState,
  SaveOutcome,
  SettingsLoaded,
  WatchBatch,
  WorklogInfo,
} from "../ipc/types";
import { bootstrap } from "../bootstrap";
import { opened, projectState } from "./fixtures";
import { INBOX_WINDOW_DEFAULT } from "./inboxFixtures";
import { effectiveSettings } from "./settingsFixtures";

const BASE = effectiveSettings();
export const SETTINGS: EffectiveSettings = effectiveSettings({
  terminal: { ...BASE.terminal, fontSize: 20 },
  explorer: { ...BASE.explorer, exclude: [] },
  claude: { ...BASE.claude, autoInstall: true },
  workspace: { ...BASE.workspace, widgets: [] },
  jira: { ...BASE.jira, url: null },
  appearance: {
    theme: "dark",
    darkPalette: "dark",
    lightPalette: "light",
    accent: "blue",
    zoom: 100,
  },
});
const APP: AppState = {
  version: 1,
  projects: [],
  active: null,
  window: {
    width: 1400,
    height: 900,
    maximized: false,
    fullscreen: false,
    x: null,
    y: null,
    monitor: null,
  },
  recent: [],
  inbox: INBOX_WINDOW_DEFAULT,
  tasksWindow: INBOX_WINDOW_DEFAULT,
  documentsWindow: INBOX_WINDOW_DEFAULT,
  guideSeen: true,
};

function fakeIpc() {
  const calls: string[] = [];
  let onClose: (reason: "user" | "sessionEnd") => void = () => undefined;
  let settingsDone: (v: SettingsLoaded) => void = () => undefined;
  const fake = {
    projectOpen: vi.fn(async (path: string) => opened("p1", path)),
    projectSave: vi.fn(async () => void calls.push("projectSave")),
    projectClose: vi.fn(async () => undefined),
    appStateLoad: vi.fn(async () => ({ state: APP, notices: [], homes: [] })),
    appStateSave: vi.fn(async () => void calls.push("appStateSave")),
    settingsLoad: vi.fn(() => new Promise<SettingsLoaded>((r) => (settingsDone = r))),
    settingsSetFontSize: vi.fn(
      async (size: number) => (calls.push(`font ${size}`), `v-font-${size}`),
    ),
    windowCloseListen: vi.fn(async (cb: typeof onClose) => void (onClose = cb)),
    dropListen: vi.fn(async () => undefined),
    terminalMemoryListen: vi.fn(async () => undefined),
    watchListen: vi.fn(async () => undefined),
    decisionsListen: vi.fn(async () => undefined),
    tasksListen: vi.fn(async () => undefined),
    followersListen: vi.fn(async () => undefined),
    followersSave: vi.fn(async (_ids: readonly string[]): Promise<SaveOutcome[]> => []),
    followersSaveStop: vi.fn(async () => undefined),
    mainWindowListen: vi.fn(async () => undefined),
    statuslineStatus: vi.fn(async () => Promise.reject(new Error("no statusline here"))),
    aiwsStatus: vi.fn(async () => Promise.reject(new Error("no AI workspace here"))),
    projectsSync: vi.fn(async () => undefined),
    runStatus: vi.fn(async () => Promise.reject(new Error("no run status here"))),
    terminalGateStatus: vi.fn(async () => Promise.reject(new Error("no terminal gate here"))),
    documentsWindowMainListen: vi.fn(async () => undefined),
    documentsWindowPanelTabs: vi.fn(async () => undefined),
    documentsWindowReturn: vi.fn(async () => []),
    documentsWindowSend: vi.fn(async () => undefined),
    documentsWindowOpen: vi.fn(async () => undefined),
    sideWindowsKeep: vi.fn(async (_id: string, _discard: boolean): Promise<FormWindow[]> => []),
    sideWindowsKeepDrafts: vi.fn(async () => undefined),
    watchSet: vi.fn(async () => 0),
    windowCloseReady: vi.fn(async () => void calls.push("closeReady")),
    windowCloseHold: vi.fn(async (hold: boolean) => (calls.push(hold ? "hold" : "release"), true)),
    windowCloseCancel: vi.fn(async () => void calls.push("cancel")),
    cliListen: vi.fn(async () => undefined),
    screenshotListen: vi.fn(async () => undefined),
    ptySpawn: vi.fn(),
    ptyWrite: vi.fn(),
    ptyWriteBinary: vi.fn(),
    ptyResize: vi.fn(),
    ptyKill: vi.fn(),
    ptyCwd: vi.fn(),
    ptyStatus: vi.fn(async () => []),
    worklogEnsure: vi.fn(async (): Promise<WorklogInfo> => ({
      dir: "workspace/worklog",
      root: "project",
      promptDir: "workspace/worklog",
      created: [],
    })),
    projectTrustStatus: vi.fn(async () => ({
      trusted: false,
      root: "/p",
      held: false,
      notices: [],
    })),
    projectTrustSet: vi.fn(async (_id: string, trusted: boolean) => ({
      trusted,
      root: "/p",
      held: false,
      notices: [],
    })),
    clipboardRead: vi.fn(),
    clipboardWrite: vi.fn(),
    draftsWrite: vi.fn(
      async (_id: string, d: { key: string }) => void calls.push(`draft ${d.key}`),
    ),
    draftsList: vi.fn(async (): Promise<Draft[]> => []),
    // Never done: the next one is planned after it, so `runAllTimers` ends.
    picturesSweep: vi.fn(() => new Promise<number>(() => undefined)),
    draftsDelete: vi.fn(async (_id: string, key: string) => void calls.push(`draft gone ${key}`)),
    draftsClear: vi.fn(async () => void calls.push("drafts cleared")),
    runUnsavedLost: vi.fn(async (n: number) => void calls.push(`lost ${n}`)),
  } satisfies Partial<Ipc>;
  // A method missing from the fake fails with its name, not as "undefined is not a function".
  const ipc = new Proxy(fake, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && prop !== "then" && !(prop in target))
        throw new Error(`fakeIpc: no fake for ipc.${prop}`);
      return Reflect.get(target, prop, receiver);
    },
  }) as Partial<Ipc> as Ipc;
  return {
    ipc,
    calls,
    close: () => onClose("user"),
    sessionEnd: () => onClose("sessionEnd"),
    loadSettings: (notices: string[] = [], settings: EffectiveSettings = SETTINGS) =>
      settingsDone({
        settings,
        notices,
        globalVersion: null,
        projectVersion: null,
        shared: null,
      }),
  };
}

export const textFile = (text = "x\n") => ({ kind: "text", text, editable: true, baseline: {} });
const fileStat = { kind: "file", size: 1, mtimeNs: "1" };

/**
 * Kodare started, with fake timers. Every file is there and holds a line of text; `over` is what the backend answers
 * instead. `settings` null: the test loads them itself.
 */
export async function startKodare(
  over: object = {},
  settings: EffectiveSettings | null = SETTINGS,
) {
  const f = fakeIpc();
  let deliver: (b: WatchBatch) => void = () => undefined;
  const ipc = Object.assign(f.ipc, {
    fsReadFile: vi.fn(async () => textFile()),
    fsStat: vi.fn(async () => fileStat),
    watchListen: vi.fn(async (on: typeof deliver) => void (deliver = on)),
    ...over,
  });
  const app = bootstrap(ipc, {
    pickDirectory: vi.fn(async () => null),
    toggleFullscreen: vi.fn(async () => {}),
  });
  if (settings) f.loadSettings([], settings);
  await vi.advanceTimersByTimeAsync(0);
  return {
    ...f,
    app,
    ipc,
    notices: () => app.store.getState().notices.map((n) => n.text),
    docs: (projectId = "p1") => app.documents.storeFor(projectId),
    /** What the backend's watcher sends. */
    watched: async (batch: Partial<WatchBatch>) => {
      deliver({ projects: [], globalSettings: false, rescan: false, ...batch });
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

/** `/p` open as `p1`, with what its project.json held. */
export async function openProject(
  over: object = {},
  { state, settings }: { state?: Partial<ProjectState>; settings?: EffectiveSettings | null } = {},
) {
  const t = await startKodare(
    {
      ...(state && {
        projectOpen: async (path: string) => opened("p1", path, { state: projectState(state) }),
      }),
      ...over,
    },
    settings,
  );
  await t.app.store.getState().open("/p");
  await vi.advanceTimersByTimeAsync(0);
  return t;
}
