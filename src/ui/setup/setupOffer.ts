// Setting a project up for Kodare (TASK-000065, D-326): when a project opens whose AI workspace does not exist, or a
// Kodare-layout project (`.kodare/` is its AI workspace, TASK-000078) whose AI workspace is not set up yet (no
// `decisions/` and no `tasks/` — a folder new to Kodare, empty or not), the project's view asks in a dialog whether
// to create it with all its folders and files: the AI workspace (Create when missing), Initialize structure (the
// folders, INDEX.md files and protocols), and KODARE.md / the CLAUDE.md block where they do not exist. "Not now" asks
// again at the next start. Framework-free apart from the store.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { AiwsStatus } from "../../ipc/types";
import type { ManagedFileServices } from "../integration/ClaudeMdSection";
import { createIfMissing } from "../integration/integration";

/** Why a project is offered the set-up. */
export type SetupOffer =
  { kind: "new"; path: string } | { kind: "missing"; path: string; shown: string };

/** Whether the project with AI workspace `aiws` is offered the set-up; `entries` lists the AI workspace's top folder
 * (only asked for when it exists). */
export function setupOffer(aiws: AiwsStatus, entries: readonly string[] | null): SetupOffer | null {
  if (aiws.state === "missing")
    return {
      kind: "missing",
      path: aiws.path,
      shown: aiws.insideRoot ? (aiws.wirePath ?? aiws.path) : (aiws.homePath ?? aiws.path),
    };
  const layout = aiws.insideRoot && aiws.wirePath === ".kodare";
  if (!layout || aiws.state !== "ok" || entries === null) return null;
  const setUp = entries.includes("decisions") || entries.includes("tasks");
  return setUp ? null : { kind: "new", path: aiws.path };
}

export interface SetupOffersState {
  byProject: Readonly<Record<string, SetupOffer>>;
  offer(projectId: string, offer: SetupOffer): void;
  /** Answered ("Set up" done, or "Not now"): not asked again in this session. */
  dismiss(projectId: string): void;
}

export type SetupOffersStore = StoreApi<SetupOffersState>;

export function createSetupOffers(): SetupOffersStore {
  const answered = new Set<string>();
  return createStore<SetupOffersState>()((set) => ({
    byProject: {},
    offer: (projectId, offer) => {
      if (answered.has(projectId)) return;
      set((s) => ({ byProject: { ...s.byProject, [projectId]: offer } }));
    },
    dismiss: (projectId) => {
      answered.add(projectId);
      set((s) => {
        const { [projectId]: _gone, ...rest } = s.byProject;
        return { byProject: rest };
      });
    },
  }));
}

/** What the set-up does, through the app's own commands. */
export interface SetupServices {
  offers: SetupOffersStore;
  aiwsCreate(projectId: string, path: string): Promise<unknown>;
  aiwsInitStructure(projectId: string, path: string): Promise<unknown>;
  kodareMd: ManagedFileServices;
  claudeMd: ManagedFileServices;
  /** Where the files are for the project. */
  names(projectId: string): Promise<{ kodareMd: string; claudeMd: string }>;
  /** The settings and widgets read again after it (the AI workspace changed). */
  refresh(projectId: string): Promise<void>;
  /** Says what was done (an info notice). */
  notify(text: string): void;
}

/** Runs the set-up for `offer`; returns what was created, in a sentence. Nothing existing is changed. */
export async function runSetup(
  projectId: string,
  offer: SetupOffer,
  s: SetupServices,
): Promise<string> {
  if (offer.kind === "missing") await s.aiwsCreate(projectId, offer.path);
  await s.aiwsInitStructure(projectId, offer.path);
  const names = await s.names(projectId);
  const made: string[] = [];
  if (await createIfMissing(projectId, s.kodareMd)) made.push(names.kodareMd);
  if (await createIfMissing(projectId, s.claudeMd)) made.push(names.claudeMd);
  await s.refresh(projectId);
  return made.length > 0
    ? `The AI workspace is set up; ${made.join(" and ")} created.`
    : "The AI workspace is set up.";
}
