import type { Ipc } from "./ipc/commands";
import { errorText, toIpcError } from "./ipc/errors";
import type {
  AgentId,
  GitChanges,
  GithubInbox,
  GitStatus,
  JiraList,
  NewsView,
  PictureList,
  UsageData,
} from "./ipc/types";
import { sourcesOf, type ProjectSession, type ProjectSources } from "./session/projectSession";
import { AGENTS } from "./state/agents";
import { tellShortage, type ComputerSource } from "./state/computer";
import type { NoticeLevel } from "./state/notices";
import type { ProjectSettingsStore } from "./state/projectSettingsStore";
import type { ProjectStoreApi } from "./state/projectStore";
import { PICTURES_DIR } from "./state/paths";
import { documentVisible, onVisibilityChange } from "./state/visibility";
import type { GlobalSettingsStore } from "./state/settingsStore";
import { createSource, type Source } from "./state/sources";
import { withoutRemote } from "./features/github";
import { JiraFailed, type TransitionServices } from "./features/jira";

/** So that the header count of a collapsed GitHub or Jira widget stays true. */
const COLLAPSED_POLL_MS = 15 * 60_000;

export interface DataSourcesDeps {
  ipc: Ipc;
  store: ProjectStoreApi;
  sessions: ReadonlyMap<string, ProjectSession>;
  globalSettings: GlobalSettingsStore;
  projectSettings: ProjectSettingsStore;
  notify(text: string, level?: NoticeLevel): void;
}

export function createDataSources(deps: DataSourcesDeps) {
  const { ipc, store, sessions, globalSettings, projectSettings, notify } = deps;
  let focused = typeof document === "undefined" || document.hasFocus();
  /** The sources rest while the window is hidden, all but the computer's: its warning is to come in time. */
  let seen = documentVisible();
  const sourceOf =
    <K extends keyof ProjectSources>(kind: K) =>
    (projectId: string): ProjectSources[K] | null =>
      sessions.get(projectId)?.sources[kind] ?? null;
  const usageSource = (agent: AgentId): Source<UsageData> => {
    // Wrapped, so "no snapshot" is data, not "loading".
    const usage = createSource<UsageData>({
      fetch: async () => {
        const [snapshot, resets] = await Promise.all([
          ipc.usageRead(agent),
          ipc.usageResets(agent).catch(() => null),
        ]);
        return { snapshot, resets };
      },
      interval: 15_000,
      describe: (e) => toIpcError(e).message,
    });
    usage.setFocused(focused);
    usage.setSeen(seen);
    return usage;
  };
  const usage = new Map(AGENTS.map(({ id }) => [id, usageSource(id)]));
  // One reading takes about 20 ms of one core. Not slower without the focus: the notice is to come in time.
  const computer: ComputerSource = createSource({
    fetch: async () => ({ computer: await ipc.computerRead() }),
    interval: () => (computer.store.getState().data?.computer?.level === "fine" ? 10_000 : 5_000),
    unfocusedInterval: 10_000,
    describe: (e) => toIpcError(e).message,
  });
  computer.setFocused(focused);
  tellShortage(computer, () => store.getState().projects, store.getState().notify);
  /** Almost out of memory, the sources go at the pace of a window without the focus. */
  const quick = () => focused && computer.store.getState().data?.computer?.level !== "critical";
  const setPace = () => {
    for (const s of sessions.values())
      for (const source of sourcesOf(s.sources)) source.setFocused(quick());
  };
  computer.store.subscribe(setPace);
  // The backend decides when Anthropic's servers are asked; this only looks whether it was time to.
  const news = createSource<NewsView>({
    fetch: () => ipc.claudeNews(),
    interval: 30 * 60_000,
    unfocusedInterval: 30 * 60_000,
    describe: (e) => toIpcError(e).message,
  });
  news.setSeen(seen);
  const gitSource = (s: ProjectSession): Source<GitStatus> => {
    const git = createSource<GitStatus>({
      fetch: () => ipc.gitStatus(s.id),
      // Changes come from the watcher; the interval catches what it cannot see.
      interval: 30_000,
      // A slow repository: four times longer, until a change on disk or a refresh.
      backoff: {
        idle: (g) => g.kind === "repository" && (g.slow || g.untrackedSkipped),
        after: 1,
        factor: 4,
      },
      describe: (e) => toIpcError(e).message,
    });
    s.gitChanges.add(() => git.trigger());
    return git;
  };
  const gitChangesSource = (s: ProjectSession): Source<GitChanges> => {
    const changes = createSource<GitChanges>({
      fetch: () => ipc.gitChanges(s.id),
      // The watcher sees only the folders open in Files.
      interval: 5_000,
      backoff: { idle: (g) => g.kind === "changes" && g.slow, after: 1, factor: 12 },
      describe: (e) => toIpcError(e).message,
    });
    s.gitChanges.add(() => changes.trigger());
    return changes;
  };
  const jiraSource = (projectId: string): Source<JiraList> =>
    createSource<JiraList>({
      fetch: async () => {
        const answer = await ipc.jiraSearch(projectId);
        if (answer.kind === "failed") throw new JiraFailed(answer.error, answer.message);
        return answer;
      },
      interval: 5 * 60_000,
      unfocusedInterval: 15 * 60_000,
      backgroundInterval: COLLAPSED_POLL_MS,
      describe: (e) => errorText(e),
    });
  // 3 searches and the notifications of each repository per read, through the user's `gh`.
  const githubSource = (s: ProjectSession): Source<GithubInbox> => {
    const github = createSource<GithubInbox>({
      fetch: () => ipc.githubInbox(s.id),
      interval: 5 * 60_000,
      unfocusedInterval: 15 * 60_000,
      backgroundInterval: COLLAPSED_POLL_MS,
      describe: (e) => toIpcError(e).message,
    });
    // Without a remote only Git on this computer is asked: a new one is found at once.
    s.gitChanges.add(() => {
      const { data } = github.store.getState();
      if (data !== null && withoutRemote(data)) github.trigger();
    });
    return github;
  };
  // The watcher tells of each change, so there is no age to show either.
  const picturesSource = (s: ProjectSession): Source<PictureList> => {
    const { overdueAfter: _, ...pictures } = createSource<PictureList>({
      fetch: () => ipc.picturesList(s.id),
      interval: null,
      backgroundInterval: COLLAPSED_POLL_MS,
      describe: (e) => toIpcError(e).message,
    });
    s.folderChanges.add((dir) => {
      if (dir === PICTURES_DIR) pictures.trigger();
    });
    return pictures;
  };
  const refreshJira = () => sessions.forEach((s) => s.sources.jira?.trigger());

  // A status change refreshes the list and every open document of that issue.
  const jiraChanges = new Set<(key: string) => void>();
  const jiraTransitions: TransitionServices & {
    onChanged(listener: (key: string) => void): () => void;
  } = {
    transitions: (projectId, key) => ipc.jiraTransitions(key, projectId),
    transition: (projectId, key, id, to) => ipc.jiraTransition(key, id, projectId, to),
    notify,
    changed: (key) => {
      refreshJira();
      jiraChanges.forEach((l) => l(key));
    },
    onChanged: (listener) => {
      jiraChanges.add(listener);
      return () => void jiraChanges.delete(listener);
    },
  };
  globalSettings.subscribe((now, before) => {
    if (JSON.stringify(now.settings?.jira) !== JSON.stringify(before.settings?.jira)) refreshJira();
  });
  projectSettings.subscribe((now, before) => {
    for (const [id, entry] of Object.entries(now.byProject)) {
      const was = before.byProject[id]?.settings?.jira;
      if (was && JSON.stringify(entry.settings?.jira) !== JSON.stringify(was))
        sessions.get(id)?.sources.jira?.trigger();
    }
  });
  if (typeof window !== "undefined") {
    const setSeen = () => {
      seen = documentVisible();
      for (const s of sessions.values())
        for (const source of sourcesOf(s.sources)) source.setSeen(seen);
      for (const source of usage.values()) source.setSeen(seen);
      news.setSeen(seen);
    };
    const setFocus = (now: boolean) => {
      focused = now;
      setPace();
      for (const source of usage.values()) source.setFocused(now);
      computer.setFocused(now);
    };
    window.addEventListener("focus", () => setFocus(true));
    window.addEventListener("blur", () => setFocus(false));
    onVisibilityChange(setSeen);
  }

  return {
    /** Null without a session. */
    git: sourceOf("git"),
    gitChanges: sourceOf("gitChanges"),
    jira: sourceOf("jira"),
    github: sourceOf("github"),
    pictures: sourceOf("pictures"),
    /** Of the agent's account; null for one of a later version. */
    usage: (agent: AgentId) => usage.get(agent) ?? null,
    computer,
    news,
    jiraTransitions,
    refreshJira,
    refreshGithub: () => sessions.forEach((s) => s.sources.github?.trigger()),
    ofSession(s: ProjectSession): ProjectSources {
      const made = {
        git: gitSource(s),
        gitChanges: gitChangesSource(s),
        jira: jiraSource(s.id),
        github: githubSource(s),
        pictures: picturesSource(s),
      };
      for (const source of sourcesOf(made)) {
        source.setFocused(quick());
        source.setSeen(seen);
      }
      return made;
    },
  };
}
