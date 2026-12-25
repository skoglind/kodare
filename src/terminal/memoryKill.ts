import type { MemoryKill } from "../ipc/types";
import { agentOf } from "../state/agents";

/** `project`: its name; undefined when it was closed meanwhile. */
export function memoryKillText(kill: MemoryKill, project: string | undefined): string {
  const ended = kill.programs.length > 0 ? kill.programs.join(" and ") : "a program";
  const terminal = kill.role === "claude" ? `${agentOf(kill.project).name} terminal` : "terminal";
  const where = project === undefined ? `a ${terminal}` : `the ${terminal} of ${project}`;
  return (
    `The computer ran out of memory. Linux ended ${ended} in ${where}. ` +
    "Kodare and the other terminals go on."
  );
}
