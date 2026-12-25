// Opening a project: its documents, what follows them, its drafts and its saved view. What it holds goes with
// `ProjectSession.dispose()`.

import { leaveSettingsField } from "./ui/focusReturn";
import type { DocumentsWindowLink } from "./documentsWindow/mainLink";
import type { DraftsStore } from "./features/decisions";
import { followPictures, type PictureReviews } from "./features/pictures";
import { hasTaskEdits, taskEdits, type TasksStore } from "./features/tasks";
import type { Ipc } from "./ipc/commands";
import type { Draft } from "./ipc/types";
import type { DecisionsStore } from "./state/decisions";
import {
  decisionShown,
  decisionViewOf,
  sameTabSet,
  taskOf,
  taskViewOf,
  viewOf,
} from "./state/documents";
import { createDocumentsStore } from "./state/documentsStore";
import { createDraftKeeper } from "./state/drafts";
import { parentOf } from "./state/explorer";
import { isAmount, isRecord, loadView } from "./state/keptView";
import type { NoticeAction, NoticeLevel } from "./state/notices";
import type { ProjectStoreApi } from "./state/projectStore";
import type { ProjectTrustStore } from "./state/projectTrust";
import { touchRecent } from "./state/quickOpen";
import { savedDocuments } from "./state/restore";
import { restorePlace } from "./state/tabPlaces";
import type { TerminalGateStore } from "./state/terminalGate";
import { pruneViews } from "./state/viewState";
import { restoreDocuments } from "./session/documentsRestore";
import { formSource, hasBegun } from "./session/formSource";
import {
  createProjectSession,
  type ProjectSession,
  type ProjectSources,
} from "./session/projectSession";
import { AIWS_CHANGED, type Watching } from "./session/watching";
import { whenShown } from "./session/whenShown";
import { trackWorklog } from "./session/worklogTracking";

interface SessionDeps {
  ipc: Ipc;
  store: ProjectStoreApi;
  /** The opened session is put in here before anything is read for it. */
  sessions: Map<string, ProjectSession>;
  sources(session: ProjectSession): ProjectSources;
  window: Pick<DocumentsWindowLink, "route" | "followPictures" | "reportPanel" | "restoreTabs">;
  pictureReviews: PictureReviews;
  watching: Pick<Watching, "send" | "workTreeChanged">;
  settings: { checkProject(projectId: string): Promise<void> };
  projectTrust: ProjectTrustStore;
  terminalGate: TerminalGateStore;
  decisions: DecisionsStore;
  tasks: TasksStore;
  answers: DraftsStore;
  saveTaskEdits(projectId: string, taskId: string): Promise<boolean>;
  decisionSeen(projectId: string, decisionId: string): void;
  /** Its settings are read too. */
  opened(projectId: string, name: string): void;
  /** The projects of the last session are open. */
  restored: Promise<unknown>;
  keepDrafts(): boolean;
  /** The stores with something of each project forget this one. */
  forget(projectId: string): void;
  notify(text: string, level?: NoticeLevel, action?: NoticeAction): void;
}

const projectIn = (store: ProjectStoreApi, projectId: string) =>
  store.getState().projects.find((p) => p.id === projectId);

export const recentsOf = (store: ProjectStoreApi, projectId: string): string[] =>
  projectIn(store, projectId)?.state.quickOpen?.recents ?? [];

export function createSessionOpener(
  deps: SessionDeps,
): (projectId: string, name: string) => ProjectSession {
  const { ipc, store, sessions, answers, watching, notify } = deps;
  const saveDocuments = (s: ProjectSession) => {
    if (s.restore === "no") store.getState().setDocuments(s.id, savedDocuments(s.docs.getState()));
  };
  const restoreWindowTabs = (s: ProjectSession) => {
    void deps.restored.then(() => deps.window.restoreTabs(s.id, s.savedView.window));
  };

  return (projectId, name) => {
    const docsIpc: Pick<Ipc, "fsReadFile" | "fsWriteFile"> = {
      fsReadFile: (...args) => ipc.fsReadFile(...args),
      fsWriteFile: async (...args) => {
        const outcome = await ipc.fsWriteFile(...args);
        if (outcome.kind === "saved") {
          // The watcher may not see the file.
          watching.workTreeChanged(projectId);
        }
        return outcome;
      },
    };
    const docs = createDocumentsStore(projectId, docsIpc, notify, {
      onCreated: (path) => sessions.get(projectId)?.folderChanges.emit(parentOf(path)),
      viewUnsaved: (doc) => {
        const view = viewOf(doc);
        const taskId = view === null ? null : taskOf(view);
        if (taskId === null || !hasTaskEdits(taskEdits.getState(), projectId, taskId)) return null;
        return {
          save: () => deps.saveTaskEdits(projectId, taskId),
          discard: () => taskEdits.getState().discard(projectId, taskId),
        };
      },
      viewBegun: (view) => hasBegun(projectId, view, answers, taskEdits),
      leaving: leaveSettingsField,
      editorConfig: (path, root) => ipc.fsEditorConfig(projectId, path, root),
      route: (target) => deps.window.route(projectId, target),
    });
    const s = createProjectSession(projectId, docs, deps.sources);
    sessions.set(projectId, s);
    s.savedView = loadView(projectId, projectIn(store, projectId)?.state.view) ?? {};
    if (s.sources.pictures) {
      s.onDispose(deps.window.followPictures(projectId, deps.pictureReviews));
      followPictures({
        id: projectId,
        source: s.sources.pictures,
        activeFiles: s.activeFiles,
        onDispose: s.onDispose,
        sweep: (id) => ipc.picturesSweep(id),
      });
    }
    // Read before this session writes its own; a later question gets a list of its own.
    let earlier: Promise<Draft[]> | null = ipc.draftsList(projectId);
    earlier.catch(() => undefined);
    const keeper = createDraftKeeper({
      projectId,
      docs,
      forms: formSource(projectId, answers, taskEdits),
      onUntitled: (doc) => {
        const saved = isRecord(s.savedView.tabs) ? s.savedView.tabs[doc.id] : undefined;
        if (!isRecord(saved)) return;
        restorePlace(projectId, doc, saved);
        const at = isAmount(saved.at);
        if (at !== null) docs.getState().move(doc.id, at);
        if (saved.active === true) docs.getState().activate(doc.id);
      },
      onForms: (ids, other) => {
        // Where the text is, behind the tab the user works in.
        const { activeId } = docs.getState();
        for (const id of ids)
          docs
            .getState()
            .openView(id.startsWith("TASK-") ? taskViewOf(id) : decisionViewOf(id), true);
        if (activeId !== null) docs.getState().activate(activeId);
        if (ids.length > 0)
          notify(`What was half-written in another window is here now: ${ids.join(", ")}`, "info");
        if (other)
          notify(
            `Something else is half-written here for the same item, so the text of the other window is in ${other.title}.`,
          );
      },
      services: {
        write: (id, draft) => ipc.draftsWrite(id, draft),
        list: (id) => {
          const list = earlier ?? ipc.draftsList(id);
          earlier = null;
          return list;
        },
        remove: (id, key) => ipc.draftsDelete(id, key),
      },
      enabled: deps.keepDrafts(),
      notify,
    });
    s.draftKeeper = keeper;
    s.onDispose(() => keeper.dispose());
    // The drafts on disk stay: the keeper no longer follows what is forgotten.
    s.onDispose(() => deps.forget(projectId));
    const files = whenShown<string>(store, projectId, (paths) =>
      docs.getState().checkDisk([...paths]),
    );
    s.onDispose(files.stop);
    s.fileChanges.add(files.tell);
    const git = whenShown<true>(store, projectId, () => s.gitChangesSeen.emit());
    s.onDispose(git.stop);
    s.gitChanges.add(() => git.tell([true]));
    const aiwsFiles = whenShown<string>(store, projectId, (paths) =>
      docs.getState().checkDisk([...paths], "aiWorkspace"),
    );
    s.onDispose(aiwsFiles.stop);
    s.aiwsFileChanges.add(aiwsFiles.tell);
    s.onDispose(
      docs.subscribe((now, before) => {
        saveDocuments(s);
        // Follows the set of tabs, not every keystroke.
        if (!sameTabSet(now.docs, before.docs)) {
          watching.send(projectId);
          pruneViews(projectId, now.docs);
          deps.window.reportPanel(projectId, now.docs);
        }
        if (now.activeId !== before.activeId) {
          const active = now.docs.find((d) => d.id === now.activeId);
          // An AI-workspace file of the same path is another file.
          s.activeFiles.emit(
            active?.kind === "file" && active.root === "project" ? active.path : null,
          );
        }
        // The restore's activations are not "recently opened".
        if (now.activeId === before.activeId || s.restore === "opening") return;
        const doc = now.docs.find((d) => d.id === now.activeId);
        const decision = doc ? decisionShown(doc) : null;
        if (decision) deps.decisionSeen(projectId, decision);
        if (doc?.kind === "file" && doc.path !== null && doc.root === "project")
          store.getState().setRecents(s.id, touchRecent(recentsOf(store, s.id), doc.path));
      }),
    );
    watching.send(projectId);
    const done = (s: ProjectSession) => {
      saveDocuments(s);
      restoreWindowTabs(s);
    };
    const tabsBack = restoreDocuments({ ipc, store, notify, done }, s);
    if (s.restore === "no") restoreWindowTabs(s);
    // The drafts of files belong in the restored tabs.
    s.draftsOffered = tabsBack.then(() => keeper.offer());
    const settingsRead = deps.settings.checkProject(projectId);
    deps.projectTrust.getState().load(projectId);
    deps.terminalGate.getState().load(projectId);
    deps.decisions.getState().track(projectId);
    deps.tasks.getState().track(projectId);
    void settingsRead.then(() => !s.disposed && deps.opened(projectId, name));
    // Only in an AI workspace that exists: opening a project never creates it.
    trackWorklog(s, {
      ensure: (id) => ipc.worklogEnsure(id),
      notify,
      name,
      changed: () => {
        s.watch.aiwsSent = AIWS_CHANGED;
        watching.send(projectId);
      },
    });
    return s;
  };
}
