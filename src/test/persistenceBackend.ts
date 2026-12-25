import type { PersistenceIpc } from "../state/persistence";
import type { AppSession, AppState, AppStateLoaded, ProjectState } from "../ipc/types";
import { FakeBackend } from "./fixtures";
import { INBOX_WINDOW_DEFAULT } from "./inboxFixtures";

const EMPTY_APP_STATE: AppState = {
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

/** What is saved of the projects and of Kodare itself; `state`: app.json as the start finds it. */
export class PersistenceBackend extends FakeBackend implements PersistenceIpc {
  saves: { id: string; state: ProjectState }[] = [];
  sessions: AppSession[] = [];
  loadNotices: string[] = [];
  homes: string[] = [];
  loadFails = false;
  saveError: unknown = null;
  /** Project saves wait for this gate when set. */
  saveGate: Promise<void> | null = null;

  constructor(
    readonly state: Partial<AppState> = {},
    missing: string[] = [],
  ) {
    super({}, missing);
  }
  async projectSave(id: string, state: ProjectState): Promise<void> {
    this.calls.push(`save ${id}`);
    if (this.saveGate) await this.saveGate;
    if (this.saveError) throw this.saveError;
    if (!this.open.has(id))
      throw { kind: "UnknownProject", message: "the project is no longer open" };
    this.saves.push({ id, state });
  }
  async appStateLoad(): Promise<AppStateLoaded> {
    this.calls.push("appStateLoad");
    if (this.loadFails) throw { kind: "Io", message: "boom" };
    return {
      state: { ...EMPTY_APP_STATE, ...this.state },
      notices: this.loadNotices,
      homes: this.homes,
    };
  }
  async appStateSave(session: AppSession): Promise<void> {
    this.calls.push("appStateSave");
    this.sessions.push(session);
  }
  async windowCloseReady(): Promise<void> {
    this.calls.push("closeReady");
  }
}
