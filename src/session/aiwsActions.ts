import type { Ipc } from "../ipc/commands";
import type { AiwsInitReport, AiwsStatus } from "../ipc/types";
import type { ProjectSession } from "./projectSession";

export interface AiwsServices {
  current(projectId: string): AiwsStatus | null;
  subscribe(projectId: string, listener: (status: AiwsStatus) => void): () => void;
  create(projectId: string, path: string): Promise<void>;
  takeOwnership(projectId: string, path: string): Promise<void>;
  initialize(projectId: string, path: string): Promise<AiwsInitReport>;
  dismissPrevious(projectId: string, path: string): Promise<void>;
  refresh(projectId: string): Promise<void>;
  openSettings(projectId: string): void;
  showInFiles(projectId: string): void;
}

interface AiwsActionDeps {
  ipc: Pick<Ipc, "aiwsCreate" | "aiwsTakeOwnership" | "aiwsInitStructure" | "aiwsDismissPrevious">;
  session(projectId: string): ProjectSession | undefined;
  refresh(projectId: string): Promise<void>;
  openSettings(projectId: string): void;
  showInFiles(projectId: string): void;
}

export function createAiwsServices(deps: AiwsActionDeps): AiwsServices {
  /** Whatever the outcome: a refusal may mean the status changed. */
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
