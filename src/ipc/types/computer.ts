import type { TerminalRole } from "./terminal";

export type ComputerLevel = "fine" | "short" | "critical";

/** `memory` in bytes; `cpu` in percent of the whole processor, null when not known (yet). */
export interface ComputerUse {
  memory: number;
  cpu: number | null;
}
export interface TerminalUse extends ComputerUse {
  /** The project's id. */
  project: string;
  role: TerminalRole;
  agents: number;
  /**
   * Kept from its Claude Code for the computer's sake: a new agent, a command that waits for memory, or the session was
   * asked to save and wait.
   */
  held: "agents" | "command" | "session" | null;
}
export interface ComputerView {
  level: ComputerLevel;
  resource: "memory" | "processor";
  /** In bytes; `available`: what programs can still get. */
  total: number;
  available: number;
  /** Without its terminals. */
  kodare: ComputerUse;
  terminals: TerminalUse[];
  /** The rule is on, and a Claude Code runs with Kodare's hooks. */
  holds: boolean;
}
