// Offered when the AI workspace does not exist, or when `.kodare/` has neither `decisions/` nor
// `tasks/`.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { AiwsStatus } from "../../ipc/types";
import type { ByAgent, FileNames } from "../integration/agentFiles";
import type { ManagedFileServices } from "../integration/ManagedFileStep";
import { createIfMissing, filePart } from "../integration/integration";
import { isKodareLayout, shownAiwsPath } from "../../state/aiwsView";
import type { NoticeAction } from "../../state/notices";
import { keep, oneOf, readKept } from "../../state/keptView";
import { agentInfo, agentOf } from "../../state/agents";
import { chosenAgent, type ProjectSettingsStore } from "../../state/projectSettingsStore";
import { without } from "../../state/perProject";

export type SetupOffer =
  { kind: "new"; path: string } | { kind: "missing"; path: string; shown: string };

/** `entries` names what of `decisions` and `tasks` it has (only asked for when it exists). */
export function setupOffer(aiws: AiwsStatus, entries: readonly string[] | null): SetupOffer | null {
  if (aiws.state === "missing")
    return {
      kind: "missing",
      path: aiws.path,
      shown: shownAiwsPath(aiws),
    };
  if (!isKodareLayout(aiws) || aiws.state !== "ok" || entries === null) return null;
  const setUp = entries.includes("decisions") || entries.includes("tasks");
  return setUp ? null : { kind: "new", path: aiws.path };
}

interface SetupOffersState {
  /** Null: nothing to ask. Absent: not known yet. */
  byProject: Readonly<Record<string, SetupOffer | null>>;
  offer(projectId: string, offer: SetupOffer | null): void;
  /** Not asked again in this session. */
  dismiss(projectId: string): void;
  /** Nor after a restart: Settings › Project still offers it. */
  later(projectId: string): void;
  /** A reopened project has a new id. */
  forget(projectId: string): void;
}

export type SetupOffersStore = StoreApi<SetupOffersState>;

const LATER = "setupLater";
const isKind = oneOf<SetupOffer["kind"]>("new", "missing");

/**
 * Asked in a trusted project only. Claude Code waits for the answer: it reads what the set-up makes as it starts,
 * and its own question about trust would stand beside this one.
 */
export const setupAnswered = (s: SetupOffersState, projectId: string): boolean =>
  s.byProject[projectId] === null;

export function createSetupOffers(): SetupOffersStore {
  const answered = new Set<string>();
  return createStore<SetupOffersState>()((set, get) => ({
    byProject: {},
    offer: (projectId, offer) => {
      if (answered.has(projectId)) return;
      const asks = offer && readKept(projectId, LATER, isKind) !== offer.kind ? offer : null;
      set((s) => ({ byProject: { ...s.byProject, [projectId]: asks } }));
    },
    later: (projectId) => {
      const offer = get().byProject[projectId];
      if (offer) keep(projectId, LATER, offer.kind);
      get().dismiss(projectId);
    },
    dismiss: (projectId) => {
      answered.add(projectId);
      set((s) => ({ byProject: { ...s.byProject, [projectId]: null } }));
    },
    forget: (projectId) => {
      answered.delete(projectId);
      set((s) => ({ byProject: without(s.byProject, projectId) }));
    },
  }));
}

export interface SetupServices {
  offers: SetupOffersStore;
  aiwsCreate(projectId: string, path: string): Promise<unknown>;
  aiwsInitStructure(projectId: string, path: string): Promise<unknown>;
  kodareMd: ManagedFileServices;
  agentMd: ByAgent<ManagedFileServices>;
  names(projectId: string): Promise<FileNames>;
  /** They say which agent the project has. */
  projectSettings: ProjectSettingsStore;
  /** The settings and widgets are read again (the AI workspace changed). */
  refresh(projectId: string): Promise<void>;
  notify(text: string, action?: NoticeAction): void;
  /** Shows where the agent is asked to fill the AI workspace in. */
  fillIn(projectId: string): void;
  /** In the project's upper terminal: it has read its instructions already. */
  claudeRuns?(projectId: string): boolean;
}

/** Returns what was created, in a sentence. Nothing existing is changed. */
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
  const agent = chosenAgent(s.projectSettings.getState(), projectId);
  const [file, name] = [s.agentMd[agent], names.agentMd[agent]];
  if (file && name && (await createIfMissing(projectId, file))) made.push(name);
  await s.refresh(projectId);
  const all =
    made.length > 0
      ? `The AI workspace is set up; ${made.join(" and ")} created.`
      : "The AI workspace is set up.";
  const lacks = file && name && (await filePart(projectId, file));
  const done =
    lacks && lacks.kind === "block" && lacks.exists && lacks.state.kind === "notInstalled"
      ? `${all} ${name} is your own: add Kodare's part to it in Settings › Project › Kodare in this project, or ${agentInfo(agent).name} does not read KODARE.md.`
      : all;
  return s.claudeRuns?.(projectId)
    ? `${done} ${agentOf(projectId).name} reads it when it is started again.`
    : done;
}
