import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { EffectiveSettings, SettingsLoaded } from "../ipc/types";
import type { ProjectStoreApi } from "../state/projectStore";
import type { createFontSizeControl, TerminalSettingsStore } from "../terminal/liveTerminals";
import type { ProjectSession } from "./projectSession";
import type { GlobalSettingsStore } from "../state/settingsStore";
import { setProjectSettings, type ProjectSettingsStore } from "../state/projectSettingsStore";

interface SettingsReloadDeps {
  ipc: Pick<Ipc, "settingsLoad" | "aiwsStatus">;
  store: ProjectStoreApi;
  terminalSettings: TerminalSettingsStore;
  fontSize: Pick<ReturnType<typeof createFontSizeControl>, "pending" | "loaded">;
  globalSettings: GlobalSettingsStore;
  projectSettings?: ProjectSettingsStore;
  session(projectId: string): ProjectSession | undefined;
  sessions(): Iterable<ProjectSession>;
  notify(text: string): void;
  relist(projectId: string): void;
}

interface SettingsReload {
  loaded: Promise<void>;
  reloadGlobal(): Promise<void>;
  checkProject(id: string): Promise<void>;
}

const excludeKey = (settings: EffectiveSettings | null) =>
  JSON.stringify(settings?.explorer.exclude);

export function createSettingsReload(deps: SettingsReloadDeps): SettingsReload {
  const { ipc, store, terminalSettings, fontSize, notify } = deps;
  // A reload shows only new notices: the app writes the file itself (font size).
  let globalNotices = new Set<string>();
  let globalReads = 0;

  const applyGlobal = (
    { settings, notices, globalVersion }: SettingsLoaded,
    keepFontSize = false,
  ) => {
    deps.globalSettings.setState({ settings, version: globalVersion });
    notices.filter((n) => !globalNotices.has(n)).forEach(notify);
    globalNotices = new Set(notices);
    terminalSettings.setState({
      // A font size change not written yet wins over the file.
      fontSize:
        keepFontSize || fontSize.pending()
          ? terminalSettings.getState().fontSize
          : settings.terminal.fontSize,
    });
  };

  let latest: Promise<void> = Promise.resolve();
  /** Only the newest counts; one that was overtaken ends when that one has. */
  const readGlobal = (apply: (l: SettingsLoaded) => void): Promise<void> => {
    const read = ++globalReads;
    latest = ipc.settingsLoad().then(
      (l) => (read === globalReads ? apply(l) : latest),
      (e: unknown) =>
        read === globalReads
          ? notify(`Could not load the settings: ${toIpcError(e).message}`)
          : latest,
    );
    return latest;
  };

  const loaded = readGlobal(applyGlobal).finally(() => fontSize.loaded());

  const reloadGlobal = () => {
    const wasPending = fontSize.pending();
    const before = excludeKey(deps.globalSettings.getState().settings);
    return readGlobal((l) => {
      applyGlobal(l, wasPending);
      if (excludeKey(l.settings) !== before) for (const s of deps.sessions()) deps.relist(s.id);
      if (deps.projectSettings) for (const s of deps.sessions()) void checkProject(s.id);
    });
  };

  const checkProject = (id: string) => {
    const session = deps.session(id);
    if (!session) return Promise.resolve();
    const state = session.settings;
    const read = ++state.reads;
    const current = () => !session.disposed && state.reads === read;
    // A failure keeps the last status; the next reload asks again.
    const aiws = ipc.aiwsStatus(id).then(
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
            settings,
            version: projectVersion,
            shared,
          });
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
        // The tree is listed again with what is known, and the reason is said once per error.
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
