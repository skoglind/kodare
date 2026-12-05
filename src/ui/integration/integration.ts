// The project's integration status (M8, REQ-INT-06 / -07, AC-M8-07 / -08; TASK-000071): Kodare's parts of a project —
// the AI workspace, KODARE.md with Kodare's section, CLAUDE.md with Kodare's block — and what each needs. Computed when
// a project opens (at most one unobtrusive notice when something is missing or outdated) and shown in Settings › This
// project › Kodare in this project (TASK-000111). With `integration.autoInstall` on, a file that does not exist is
// created at open; a file that exists is never changed here (any change to it is previewed in its step first, AC-M8-06).
import { toIpcError } from "../../ipc/errors";
import type { AiwsStatus, BlockState } from "../../ipc/types";
import type { ManagedFileServices } from "./ClaudeMdSection";

/** One managed file's part: its block's state, or why it could not be read. */
export type FilePart =
  { kind: "block"; exists: boolean; state: BlockState } | { kind: "error"; message: string };

export interface IntegrationStatus {
  aiws: AiwsStatus;
  kodareMd: FilePart;
  claudeMd: FilePart;
}

export interface IntegrationServices {
  aiwsStatus(projectId: string): Promise<AiwsStatus>;
  kodareMd: ManagedFileServices;
  claudeMd: ManagedFileServices;
}

async function filePart(projectId: string, file: ManagedFileServices): Promise<FilePart> {
  try {
    const read = await file.read(projectId);
    const plan = await file.plan(projectId, read?.text ?? "", false);
    return { kind: "block", exists: read !== null, state: plan.state };
  } catch (e) {
    return { kind: "error", message: toIpcError(e).message };
  }
}

/** The status of project `projectId`'s parts now (reads only). */
export async function integrationStatus(
  projectId: string,
  services: IntegrationServices,
): Promise<IntegrationStatus> {
  const [aiws, kodareMd, claudeMd] = await Promise.all([
    services.aiwsStatus(projectId),
    filePart(projectId, services.kodareMd),
    filePart(projectId, services.claudeMd),
  ]);
  return { aiws, kodareMd, claudeMd };
}

/** How a file's part reads in one line; `name` is the file. */
export function fileText(name: string, part: FilePart): string {
  if (part.kind === "error") return `${name} cannot be read: ${part.message}`;
  const s = part.state;
  switch (s.kind) {
    case "notInstalled":
      return part.exists ? `${name} has no Kodare part` : `${name} does not exist`;
    case "upToDate":
      return `${name} is up to date`;
    case "updateAvailable":
      return `${name}: an update of Kodare's part is available`;
    case "userModified":
      return `${name}: Kodare's part was changed by hand — review it`;
    case "newer":
      return `${name}: Kodare's part was written by a newer Kodare`;
    case "malformed":
      return `${name}: Kodare's markers are broken (${s.reason})`;
    case "duplicate":
      return `${name}: Kodare's part is there twice`;
  }
}

/** How the AI workspace reads in one line, and whether it needs the user. */
export function aiwsText(aiws: AiwsStatus): { text: string; attention: boolean } {
  const where = aiws.insideRoot ? (aiws.wirePath ?? aiws.path) : (aiws.homePath ?? aiws.path);
  if (aiws.owner?.kind === "other")
    return { text: `${where} is used by another project (${aiws.owner.name})`, attention: true };
  if (aiws.heldBy) return { text: `${where} is in use by another open project`, attention: true };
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

/** Whether a file's part needs the user (anything but up to date; a newer Kodare's part is left alone). */
export function needsAttention(part: FilePart): boolean {
  return part.kind === "error" || (part.state.kind !== "upToDate" && part.state.kind !== "newer");
}

/** The parts that need the user, one short phrase each (empty: all is well). */
export function attention(
  status: IntegrationStatus,
  names: { kodareMd: string; claudeMd: string },
) {
  const out: string[] = [];
  const aiws = aiwsText(status.aiws);
  if (aiws.attention) out.push(`the AI workspace ${aiws.text}`);
  if (needsAttention(status.kodareMd)) out.push(fileText(names.kodareMd, status.kodareMd));
  if (needsAttention(status.claudeMd)) out.push(fileText(names.claudeMd, status.claudeMd));
  return out;
}

/**
 * Creates `file` when it does not exist, holding only Kodare's part (nothing of the user's to preview). True when it
 * was created; an existing file is never touched.
 */
export async function createIfMissing(
  projectId: string,
  file: ManagedFileServices,
): Promise<boolean> {
  if ((await file.read(projectId)) !== null) return false;
  const plan = await file.plan(projectId, "", false);
  if (plan.state.kind !== "notInstalled" || plan.next === null) return false;
  const out = await file.write(projectId, plan.next, null);
  return out.kind === "saved";
}

export interface OpenDeps extends IntegrationServices {
  /** `integration.autoInstall` now. */
  autoInstall(): Promise<boolean>;
  /** Where the files are for the project (the Kodare layout moves them). */
  names(projectId: string): Promise<{ kodareMd: string; claudeMd: string }>;
  /** The project's display name. */
  projectName(projectId: string): string;
  notify(text: string): void;
}

/**
 * At project open (REQ-INT-07, AC-M8-08): with auto-install on, creates the files that do not exist (and only those);
 * then shows at most one notice naming what needs the user — an outdated, hand-changed or broken part, an AI
 * workspace that cannot be used. A missing file or a part that cannot be read is shown in Settings › This project ›
 * Kodare in this project only (D-324); nothing is thrown.
 */
export async function onProjectOpen(projectId: string, deps: OpenDeps): Promise<void> {
  try {
    const names = await deps.names(projectId);
    const created: string[] = [];
    if (await deps.autoInstall()) {
      // Only into a usable AI workspace: the block names its folders.
      const aiws = await deps.aiwsStatus(projectId);
      if (aiws.state === "ok") {
        if (await createIfMissing(projectId, deps.kodareMd)) created.push(names.kodareMd);
        if (await createIfMissing(projectId, deps.claudeMd)) created.push(names.claudeMd);
      }
    }
    const status = await integrationStatus(projectId, deps);
    // Announced: what is outdated, changed by hand, broken or in conflict. A file that is simply not there is the
    // normal state of a project that has not opted in: the view offers Create, and a notice at every open would be
    // noise that covers the window (D-324). Nor a part that cannot be read (the view says why).
    const quiet = (part: FilePart): FilePart =>
      part.kind === "error" || (part.kind === "block" && part.state.kind === "notInstalled")
        ? UP_TO_DATE
        : part;
    const open = attention(
      { ...status, kodareMd: quiet(status.kodareMd), claudeMd: quiet(status.claudeMd) },
      names,
    );
    if (created.length === 0 && open.length === 0) return;
    const name = deps.projectName(projectId);
    const parts = [
      ...(created.length > 0 ? [`created ${created.join(" and ")}`] : []),
      ...(open.length > 0
        ? [`${open.join("; ")} (Settings › This project › Kodare in this project)`]
        : []),
    ];
    deps.notify(`Kodare in ${name}: ${parts.join("; ")}.`);
  } catch {
    // Not even the AI workspace could be read: the view says why when it is opened.
  }
}

const UP_TO_DATE: FilePart = { kind: "block", exists: true, state: { kind: "upToDate" } };
