// What each of Kodare's parts of a project needs. Changes to existing files are previewed in their
// step.
import { shownAiwsPath } from "../../state/aiwsView";
import { toIpcError } from "../../ipc/errors";
import type { AgentId, AiwsStatus, BlockState } from "../../ipc/types";
import type { ByAgent, FileNames } from "./agentFiles";
import type { ManagedFileServices } from "./ManagedFileStep";
import type { RuleFileServices } from "./RuleUpdates";

/** Where Claude Code is asked to fill the AI workspace in, in the project's Settings. */
export const INIT_SECTION = "settings-project-init";

/** Its block's state, or why it could not be read. */
export type FilePart =
  { kind: "block"; exists: boolean; state: BlockState } | { kind: "error"; message: string };

interface IntegrationStatus {
  aiws: AiwsStatus;
  kodareMd: FilePart;
  /** Null: the agent reads none that Kodare knows. */
  agentMd: FilePart | null;
}

export interface IntegrationServices {
  aiwsStatus(projectId: string): Promise<AiwsStatus>;
  kodareMd: ManagedFileServices;
  /** What each agent reads by itself. */
  agentMd: ByAgent<ManagedFileServices>;
  rules?: RuleFileServices;
}

export async function filePart(projectId: string, file: ManagedFileServices): Promise<FilePart> {
  try {
    const read = await file.read(projectId);
    const plan = await file.plan(projectId, read?.text ?? "");
    return { kind: "block", exists: read !== null, state: plan.state };
  } catch (e) {
    return { kind: "error", message: toIpcError(e).message };
  }
}

async function integrationStatus(
  projectId: string,
  agent: AgentId,
  services: IntegrationServices,
): Promise<IntegrationStatus> {
  const file = services.agentMd[agent];
  const [aiws, kodareMd, agentMd] = await Promise.all([
    services.aiwsStatus(projectId),
    filePart(projectId, services.kodareMd),
    file ? filePart(projectId, file) : null,
  ]);
  return { aiws, kodareMd, agentMd };
}

export function partText(part: FilePart): string {
  if (part.kind === "error") return `Cannot be read: ${part.message}`;
  const s = part.state;
  switch (s.kind) {
    case "notInstalled":
      return part.exists ? "No Kodare part" : "Not created yet";
    case "upToDate":
      return "Up to date";
    case "updateAvailable":
      return "Update available";
    case "userModified":
      return "Update available · changed by hand";
    case "newer":
      return "Written by a newer Kodare";
    case "malformed":
      return `Kodare's markers are broken (${s.reason})`;
    case "duplicate":
      return "Kodare's part is there twice";
  }
}

/**
 * Why a part has an update when Kodare's own text (last changed in version `text`) is not newer.
 */
export const movedNote = (s: BlockState, text: number): string | null =>
  (s.kind === "updateAvailable" || s.kind === "userModified") && s.installed >= text
    ? "The AI workspace changed"
    : null;

export function aiwsText(aiws: AiwsStatus): { text: string; attention: boolean } {
  const where = shownAiwsPath(aiws);
  if (aiws.owner?.kind === "other")
    return { text: `${where} is used by another project (${aiws.owner.name})`, attention: true };
  if (aiws.heldBy)
    return {
      text: aiws.heldBy.thisProject
        ? `${where} is in use by another Kodare that has this project open`
        : `${where} is in use by another open project`,
      attention: true,
    };
  switch (aiws.state) {
    case "ok":
      return { text: `${where} is ready`, attention: false };
    case "notWritable":
      return { text: `${where} is read-only`, attention: true };
    case "missing":
      return { text: `${where} does not exist yet`, attention: true };
    case "unconfirmed":
      return { text: `${where} is outside the project and not confirmed`, attention: true };
    case "refused":
      return { text: `${where} cannot be used (${aiws.caution ?? "refused"})`, attention: true };
    case "notADirectory":
      return { text: `${where} is not a folder`, attention: true };
    case "inaccessible":
      return { text: `${where} cannot be opened`, attention: true };
  }
}

/** Anything but up to date; a newer Kodare's part is left alone. */
export function needsAttention(part: FilePart): boolean {
  return part.kind === "error" || (part.state.kind !== "upToDate" && part.state.kind !== "newer");
}

export function attention(status: IntegrationStatus, names: FileNames, agent: AgentId) {
  const out: string[] = [];
  const aiws = aiwsText(status.aiws);
  // The set-up question names a missing one.
  if (aiws.attention && status.aiws.state !== "missing") out.push(`the AI workspace ${aiws.text}`);
  if (needsAttention(status.kodareMd)) out.push(`${names.kodareMd}: ${partText(status.kodareMd)}`);
  if (status.agentMd && needsAttention(status.agentMd))
    out.push(`${names.agentMd[agent]}: ${partText(status.agentMd)}`);
  return out;
}

/** True when it was created, holding only Kodare's part; an existing file is never touched. */
export async function createIfMissing(
  projectId: string,
  file: ManagedFileServices,
): Promise<boolean> {
  if ((await file.read(projectId)) !== null) return false;
  const plan = await file.plan(projectId, "");
  if (plan.state.kind !== "notInstalled" || plan.next === null) return false;
  const out = await file.write(projectId, plan.next, null);
  return out.kind === "saved";
}

export interface OpenDeps extends IntegrationServices {
  /** The Kodare layout moves them. */
  names(projectId: string): Promise<FileNames>;
  /** The project's. */
  agent: AgentId;
  projectName(projectId: string): string;
  notify(text: string): void;
}

/** At most one notice; nothing is thrown. */
export async function onProjectOpen(projectId: string, deps: OpenDeps): Promise<void> {
  try {
    const { agent } = deps;
    const names = await deps.names(projectId);
    const status = await integrationStatus(projectId, agent, deps);
    const missing = (part: FilePart) => part.kind === "block" && part.state.kind === "notInstalled";
    // A file that is not there is the normal state of a project that has not opted in: a notice at
    // every open would be noise. With KODARE.md it has: then the agent works without knowing it. A
    // part that cannot be read is not announced: the view says why.
    const optedIn = !missing(status.kodareMd) && status.kodareMd.kind === "block";
    const quiet = (part: FilePart): FilePart =>
      part.kind === "error" || (!optedIn && missing(part)) ? UP_TO_DATE : part;
    const open = attention(
      {
        ...status,
        kodareMd: quiet(status.kodareMd),
        agentMd: status.agentMd && quiet(status.agentMd),
      },
      names,
      agent,
    );
    const rules = (await deps.rules?.updates(projectId).catch(() => [])) ?? [];
    if (rules.length > 0) open.push(`an update of ${rules.map((u) => u.path).join(", ")}`);
    if (open.length === 0) return;
    const name = deps.projectName(projectId);
    deps.notify(
      `Kodare in ${name}: ${open.join("; ")} (Settings › Project › Kodare in this project).`,
    );
  } catch {
    // Not even the AI workspace could be read: the view says why when it is opened.
  }
}

const UP_TO_DATE: FilePart = { kind: "block", exists: true, state: { kind: "upToDate" } };
