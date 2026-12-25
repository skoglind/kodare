import type { MaxAgents } from "../../ipc/types";
import type { DropdownOption } from "../../ui/common/Dropdown";
import { AGENTS } from "../../state/agents";
import { USAGE_MAX_AGENTS } from "./usageRules";

export const maxAgentsText = (max: MaxAgents): string =>
  max === "none" ? "No maximum" : String(max);

/** Those whose own agents Kodare can hold back. */
export const LIMITED = AGENTS.filter((a) => a.abilities.limitsAgents)
  .map((a) => a.name)
  .join(" and ");

export const MAX_AGENTS_INFO = `How many agents may run at once beside the main session, for ${LIMITED}. With a maximum, Claude Code starts no workflows.`;

export const MAX_AGENTS_OPTIONS: readonly DropdownOption<string>[] = [
  "none" as const,
  ...Array.from({ length: USAGE_MAX_AGENTS + 1 }, (_, n) => n),
].map((max) => ({ value: String(max), label: maxAgentsText(max) }));

export const maxAgentsOf = (value: string): MaxAgents => (value === "none" ? value : Number(value));

/** `own` lets Claude run more than `all`: used only in a trusted project. */
export const moreAgents = (own: MaxAgents, all: MaxAgents): boolean =>
  all !== "none" && (own === "none" || own > all);
