// Settings load and live reload (T-M4-05, AC-M4-08, D-053): the global file is read at start and again when it
// changes; a project's file is read when the project opens and when it changes, for its notices. The trees are
// listed again when an exclude list changed (the backend reads it per listing). An invalid edit keeps the previous
// settings (the backend's notice says so). Only the newest read of each file is applied (F-T-M4-05-05). Each project
// read also re-resolves its AI workspace (T-M5-04): a changed location is noticed by the backend, which keeps the
// previous one to show (D-119), and the new status reaches the session's listeners.
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { EffectiveSettings, SettingsLoaded } from "../ipc/types";
import type { ProjectStoreApi } from "../state/projectStore";
import type { createFontSizeControl, TerminalSettingsStore } from "../terminal/liveTerminals";
import type { ProjectSession } from "./projectSession";
import type { GlobalSettingsStore } from "../state/settingsStore";
import { setProjectSettings, type ProjectSettingsStore } from "../state/projectSettingsStore";

export interface SettingsReloadDeps {
  ipc: Pick<Ipc, "settingsLoad" | "aiwsStatus">;
  store: ProjectStoreApi;
  terminalSettings: TerminalSettingsStore;
  fontSize: Pick<ReturnType<typeof createFontSizeControl>, "pending" | "loaded">;
  /** Receives every applied global load (the Workspace panel, the Settings view). */
  globalSettings?: GlobalSettingsStore;
  /** Receives each project's own settings as read (D-103). */
  projectSettings?: ProjectSettingsStore;
  session(projectId: string): ProjectSession | undefined;
  sessions(): Iterable<ProjectSession>;
  notify(text: string): void;
  /** Lists the project's listed folders again. */
  relist(projectId: string): void;
}

export interface SettingsReload {
  /** Settles when the first global read is done (applied or reported). */
  loaded: Promise<void>;
  /** The global file changed (or events were lost): read and applied again; settles when applied (or failed). */
  reloadGlobal(): Promise<void>;
  /** Reads project `id`'s settings for their notices and its own settings (D-103); re-lists the tree when its
   * excludes changed; re-resolves its AI workspace (T-M5-04). Settles when applied (or reported). */
  checkProject(id: string): Promise<void>;
}

/** What decides which entries the trees list: the exclude patterns and whether `.kodare/` is shown (TASK-000078). */
const excludeKey = (settings: EffectiveSettings) =>
  JSON.stringify([settings.explorer.exclude, settings.explorer.showKodareFolder]);

export function createSettingsReload(deps: SettingsReloadDeps): SettingsReload {
  const { ipc, store, terminalSettings, fontSize, notify } = deps;
  // The global settings notices shown last: a reload shows only new ones (the app writes the file itself: font size).
  let globalNotices = new Set<string>();
  /** The global exclude list (and whether `.kodare/` is shown, TASK-000078) last applied: a reload re-lists the trees
   * only when it changed (F-T-M4-05-10). */
  let globalExclude: string | null = null;
  let globalReads = 0;

  const applyGlobal = (
    { settings, notices, globalVersion }: SettingsLoaded,
    keepFontSize = false,
  ) => {
    deps.globalSettings?.setState({ settings, version: globalVersion });
    notices.filter((n) => !globalNotices.has(n)).forEach(notify);
    globalNotices = new Set(notices);
    globalExclude = excludeKey(settings);
    terminalSettings.setState({
      // A font size change of this session not written yet (or when the file was read) wins over the file (AC-M4-08,
      // F-T-M4-05-09).
      fontSize:
        keepFontSize || fontSize.pending()
          ? terminalSettings.getState().fontSize
          : settings.terminal.fontSize,
      scrollback: settings.terminal.scrollback,
    });
  };

  const loaded = ipc
    .settingsLoad()
    .then((l) => applyGlobal(l))
    .catch((e) => notify(`Could not load the settings: ${toIpcError(e).message}`))
    .finally(() => fontSize.loaded());

  const reloadGlobal = () => {
    const read = ++globalReads;
    const wasPending = fontSize.pending();
    const before = globalExclude;
    return ipc
      .settingsLoad()
      .then((l) => {
        if (read !== globalReads) return;
        applyGlobal(l, wasPending);
        if (globalExclude !== before) for (const s of deps.sessions()) deps.relist(s.id);
        // Each project sees the global values it does not set itself (D-109): read again.
        if (deps.projectSettings) for (const s of deps.sessions()) void checkProject(s.id);
      })
      .catch((e) => notify(`Could not load the settings: ${toIpcError(e).message}`));
  };

  const checkProject = (id: string) => {
    const session = deps.session(id);
    if (!session) return Promise.resolve();
    const state = session.settings;
    const read = ++state.reads;
    // A reply after the project closed, or after a newer read, is ignored.
    const current = () => !session.disposed && state.reads === read;
    // The AI workspace, resolved again with these settings; a failure keeps the last status (the next reload asks
    // again).
    const aiws = Promise.resolve()
      .then(() => ipc.aiwsStatus(id))
      .then(
        (status) => {
          if (!current()) return;
          session.aiws = status;
          session.aiwsStatus.emit(status);
        },
        () => undefined,
      );
    const loaded = ipc
      .settingsLoad(id)
      .then(({ settings, notices, projectVersion, shared }) => {
        if (!current()) return;
        if (deps.projectSettings)
          setProjectSettings(deps.projectSettings, id, {
            github: settings.workspace.github,
            settings,
            version: projectVersion,
            shared,
          });
        // Only the project's own notices: the global ones are shown by the global reload.
        const own = notices.filter((n) => !globalNotices.has(n));
        const key = JSON.stringify(own);
        if (state.notices !== key) own.forEach(notify);
        state.notices = key;
        const exclude = excludeKey(settings);
        const before = state.exclude;
        state.exclude = exclude;
        if (before !== undefined && before !== exclude) deps.relist(id);
      })
      .catch((e: unknown) => {
        if (!current()) return;
        // Not silent (F-M4-Q-02): the tree is listed again with what is known, and the reason is said once per error.
        const name = store.getState().projects.find((p) => p.id === id)?.name ?? "the project";
        const key = `failed: ${toIpcError(e).message}`;
        if (state.notices !== key)
          notify(`Could not read the settings of ${name}: ${toIpcError(e).message}`);
        state.notices = key;
        deps.relist(id);
      });
    return Promise.all([loaded, aiws]).then(() => undefined);
  };

  return { loaded, reloadGlobal, checkProject };
}
