// The AI workspace's actions for the Explorer node and Settings › Project (T-M5-07, T-M5-08): Create, Take ownership,
// Initialize structure and Dismiss of a previous location, each the user's explicit action on the path they saw. After
// each one the project's status is asked again (`checkProject`), which emits the new `aiwsStatus`: the worklog is
// ensured again under it (worklogTracking, T-M5-06), the widgets re-read and both views follow.
import type { Ipc } from "../ipc/commands";
import type { AiwsInitReport, AiwsStatus } from "../ipc/types";
import type { ProjectSession } from "./projectSession";

export interface AiwsServices {
  /** The status last resolved (null until the first answer). */
  current(projectId: string): AiwsStatus | null;
  /** Each new status of the project. */
  subscribe(projectId: string, listener: (status: AiwsStatus) => void): () => void;
  create(projectId: string, path: string): Promise<void>;
  takeOwnership(projectId: string, path: string): Promise<void>;
  initialize(projectId: string, path: string): Promise<AiwsInitReport>;
  dismissPrevious(projectId: string, path: string): Promise<void>;
  /** Asks for the status again ("Check again": a lock held by another project may be free now). */
  refresh(projectId: string): Promise<void>;
  /** Opens Settings › Project (where the project is trusted and the folder is set). */
  openSettings(projectId: string): void;
  /** Shows the AI workspace in the Files tab: its node, or its folder in the project tree. */
  showInFiles(projectId: string): void;
}

export interface AiwsActionDeps {
  ipc: Pick<Ipc, "aiwsCreate" | "aiwsTakeOwnership" | "aiwsInitStructure" | "aiwsDismissPrevious">;
  session(projectId: string): ProjectSession | undefined;
  /** Reads the project's settings and AI workspace status again and emits it (`settingsReload.checkProject`). */
  refresh(projectId: string): Promise<void>;
  openSettings(projectId: string): void;
  showInFiles(projectId: string): void;
}

export function createAiwsServices(deps: AiwsActionDeps): AiwsServices {
  /** Runs the action, then the status is asked again whatever the outcome (a refusal may mean it changed). */
  const then = async <T>(projectId: string, action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } finally {
      await deps.refresh(projectId);
    }
  };
  return {
    current: (projectId) => deps.session(projectId)?.aiws ?? null,
    subscribe: (projectId, listener) =>
      deps.session(projectId)?.aiwsStatus.add(listener) ?? (() => {}),
    create: (projectId, path) =>
      then(projectId, () => deps.ipc.aiwsCreate(projectId, path)).then(() => undefined),
    takeOwnership: (projectId, path) =>
      then(projectId, () => deps.ipc.aiwsTakeOwnership(projectId, path)).then(() => undefined),
    initialize: (projectId, path) =>
      then(projectId, () => deps.ipc.aiwsInitStructure(projectId, path)),
    dismissPrevious: (projectId, path) =>
      then(projectId, () => deps.ipc.aiwsDismissPrevious(projectId, path)).then(() => undefined),
    refresh: (projectId) => deps.refresh(projectId),
    openSettings: (projectId) => deps.openSettings(projectId),
    showInFiles: (projectId) => deps.showInFiles(projectId),
  };
}
