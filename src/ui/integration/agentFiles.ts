// The files with a section of Kodare's. Their text is the backend's (`managed/sections.rs`).
import AGENTS_MD from "../../../src-tauri/templates/agents-md-changes.json";
import CLAUDE_MD from "../../../src-tauri/templates/claude-md-changes.json";
import type { AgentId, InstructionFile } from "../../ipc/types";
import { AGENTS } from "../../state/agents";
import { versionsOf } from "./changeLists";

export const CLAUDE_MD_TEXT_VERSION = versionsOf(CLAUDE_MD).text;
export const AGENTS_MD_TEXT_VERSION = versionsOf(AGENTS_MD).text;

/**
 * As Kodare's sections name it: relative to the project root inside it; outside it `~/…` or
 * absolute, never `../…`, which an agent would resolve from wherever the file is read.
 */
export function blockAiwsDir(aiws: {
  insideRoot: boolean;
  wirePath: string | null;
  homePath: string | null;
  path: string;
  configured: string;
}): string {
  const dir = aiws.insideRoot ? (aiws.wirePath ?? aiws.configured) : (aiws.homePath ?? aiws.path);
  return dir || "workspace";
}

/** One for each agent that reads a file of its own; none for one that Kodare knows no file of. */
export type ByAgent<T> = Readonly<Partial<Record<AgentId, T>>>;

export const byAgent = <T>(of: (agent: AgentId, file: InstructionFile) => T): ByAgent<T> =>
  Object.fromEntries(
    AGENTS.flatMap(({ id, instructions }) => (instructions ? [[id, of(id, instructions)]] : [])),
  );

export interface FileNames {
  kodareMd: string;
  agentMd: ByAgent<string>;
}

/** Relative to the project root. */
export const integrationPaths = (layout: boolean): FileNames => ({
  kodareMd: layout ? ".kodare/KODARE.md" : "KODARE.md",
  agentMd: byAgent((_, file) => (layout ? file.inLayout : file.name)),
});

const MANAGED = new Set(
  [true, false].map(integrationPaths).flatMap((p) => [p.kodareMd, ...Object.values(p.agentMd)]),
);
/** KODARE.md or an agent's own file, wherever a project may have it. */
export const isManagedFile = (path: string): boolean => MANAGED.has(path);
