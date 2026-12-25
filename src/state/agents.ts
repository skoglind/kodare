// The agents Kodare can start, as `kodare-core/src/agent.rs` has them (`agents.test.ts` holds them equal). Texts and controls ask here,
// with the agent of the terminal they are about, never for one by name.
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { Abilities, AgentId, AgentInfo, InstructionFile, SideProject } from "../ipc/types";
import { without } from "./perProject";

const ALL_ABILITIES: Abilities = {
  state: true,
  told: true,
  seesPrompt: true,
  usage: true,
  model: true,
  compacts: true,
  limitsAgents: true,
  installs: true,
};

const NO_ABILITIES: Abilities = {
  state: false,
  told: false,
  seesPrompt: false,
  usage: false,
  model: false,
  compacts: false,
  limitsAgents: false,
  installs: false,
};

const CLAUDE_MD: InstructionFile = { name: "CLAUDE.md", inLayout: ".claude/CLAUDE.md" };
const AGENTS_MD: InstructionFile = { name: "AGENTS.md", inLayout: "AGENTS.md" };

/** Those that can be chosen. */
export const AGENTS: readonly AgentInfo[] = [
  {
    id: "claude",
    name: "Claude Code",
    abilities: ALL_ABILITIES,
    instructions: CLAUDE_MD,
  },
  {
    id: "codex",
    name: "Codex",
    abilities: {
      ...ALL_ABILITIES,
      seesPrompt: false,
      model: false,
      compacts: false,
      installs: false,
    },
    instructions: AGENTS_MD,
  },
  {
    id: "copilot",
    name: "Copilot CLI",
    abilities: { ...NO_ABILITIES, state: true, told: true, seesPrompt: true },
    instructions: CLAUDE_MD,
  },
  {
    id: "opencode",
    name: "opencode",
    abilities: { ...NO_ABILITIES, state: true, told: true },
    instructions: AGENTS_MD,
  },
  {
    id: "qwen",
    name: "Qwen Code",
    abilities: { ...NO_ABILITIES, state: true },
    instructions: AGENTS_MD,
  },
  {
    id: "antigravity",
    name: "Antigravity CLI",
    abilities: { ...NO_ABILITIES, state: true, told: true, seesPrompt: true },
    instructions: AGENTS_MD,
  },
];

/** One of a later version is only named. */
const UNKNOWN: AgentInfo = {
  id: "unknown",
  name: "The agent",
  abilities: NO_ABILITIES,
  instructions: null,
};

export const agentInfo = (id: AgentId): AgentInfo => AGENTS.find((a) => a.id === id) ?? UNKNOWN;

/** What only the page says of an agent. */
interface Words {
  /** Where the full name is too long. */
  short?: string;
  /** Updates it, for the user to run. */
  update?: string;
  /** It says something else as soon as the user writes there. */
  saysWriting?: true;
  /** Settings has a section for it, where the user sets up that its usage is read. */
  ownSettings?: true;
  /** The user's part in Kodare telling it things: said where the agent is chosen. */
  asksFirst?: string;
  /** Why Kodare can tell this one nothing, and what helps. */
  deaf?: string;
}

const WORDS: Partial<Record<AgentId, Words>> = {
  claude: { short: "Claude", update: "claude update", ownSettings: true },
  codex: {
    saysWriting: true,
    update: "npm install -g @openai/codex@latest",
    asksFirst: "Say yes when Codex asks whether to trust the hooks: Kodare tells it things by them",
    deaf: "Kodare tells Codex things by hooks, and they do not run here: you have not said yes to them, you started Codex yourself, it is too old, or this is Windows, where they are not used yet. Choose Restart shell in the terminal's menu, and say yes when Codex asks you to review its hooks. Those that run $KODARE_HOOK are Kodare's.",
  },
  copilot: { short: "Copilot", update: "npm install -g @github/copilot@latest" },
  opencode: {
    deaf: "Kodare tells opencode things over a server that it starts with it, and there is none here: opencode has not started yet or has ended, you started it yourself, its version is older than 2, or this is Windows, where that is not used yet. Choose Restart shell in the terminal's menu.",
  },
  qwen: { short: "Qwen" },
  antigravity: { short: "Antigravity", update: "agy update" },
};

export const wordsOf = ({ id }: AgentInfo): Words => WORDS[id] ?? {};

export const shortName = (agent: AgentInfo): string => wordsOf(agent).short ?? agent.name;

interface ProjectAgents {
  /** In what is about no project. */
  default: AgentId;
  /** The one that starts next: where no terminal has started yet. */
  chosen: Readonly<Record<string, AgentId>>;
  /** Of the upper terminal, once it has started. */
  byProject: Readonly<Record<string, AgentId>>;
  /** Where the one that runs can be told nothing, although Kodare could. */
  deaf: Readonly<Record<string, true>>;
}

export const projectAgents = createStore<ProjectAgents>(() => ({
  default: "claude",
  chosen: {},
  byProject: {},
  deaf: {},
}));

const DEAF: readonly AgentInfo[] = AGENTS.map((a) => ({
  ...a,
  abilities: { ...a.abilities, told: false },
}));

function infoIn(s: ProjectAgents, projectId: string | null): AgentInfo {
  const info = agentInfo(
    (projectId !== null && (s.byProject[projectId] ?? s.chosen[projectId])) || s.default,
  );
  const deaf = projectId !== null && s.deaf[projectId] === true;
  return (deaf && DEAF.find((a) => a.id === info.id)) || info;
}

/** The agent of the project's upper terminal; null: of no project. */
export const agentOf = (projectId: string | null): AgentInfo =>
  infoIn(projectAgents.getState(), projectId);

export const useAgent = (projectId: string | null): AgentInfo =>
  useStore(projectAgents, (s) => infoIn(s, projectId));

const nextIn = (s: ProjectAgents, projectId: string): AgentInfo =>
  agentInfo(s.chosen[projectId] ?? s.default);

/** The one that the project's upper terminal starts next, whatever runs there now. */
export const nextAgent = (projectId: string): AgentInfo =>
  nextIn(projectAgents.getState(), projectId);

export const useNextAgent = (projectId: string): AgentInfo =>
  useStore(projectAgents, (s) => nextIn(s, projectId));

/** Null: the project is closed. */
export function setAgent(projectId: string, id: AgentId | null): void {
  projectAgents.setState(({ byProject }) => {
    if ((byProject[projectId] ?? null) === id) return {};
    return {
      byProject: id === null ? without(byProject, projectId) : { ...byProject, [projectId]: id },
    };
  });
}

export const isDeaf = (projectId: string): boolean =>
  projectAgents.getState().deaf[projectId] === true;

export function setDeaf(projectId: string, is: boolean): void {
  projectAgents.setState(({ deaf }) => {
    if ((deaf[projectId] ?? false) === is) return {};
    return { deaf: is ? { ...deaf, [projectId]: true } : without(deaf, projectId) };
  });
}

/** In a window without terminals: as the main window says. */
export const followAgents = (projects: readonly SideProject[]): void =>
  projectAgents.setState({
    byProject: Object.fromEntries(projects.map((p) => [p.id, p.agent])),
    deaf: Object.fromEntries(projects.flatMap((p) => (p.deaf ? [[p.id, true]] : []))),
  });

/** For a text about several projects: the name when they have the same agent. */
export function commonName(projectIds: readonly string[], several = "each agent"): string {
  const names = new Set(projectIds.map((id) => agentOf(id).name));
  if (names.size > 1) return several;
  return [...names][0] ?? agentOf(null).name;
}
