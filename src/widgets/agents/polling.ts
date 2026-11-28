// How the shared `claude agents` poll backs off (J14, AC-M10-10', D-012): with no Claude Code session for 3 polls in
// a row, `claude agents` runs at most once per 4 configured intervals (15 s → 60 s focused, 60 s → 240 s unfocused);
// a session, a manual refresh or an expanded widget brings the configured interval back.
import type { AgentsList } from "../../ipc/types";
import type { SourceOptions } from "../../state/sources";

/** Nothing to watch: no session at all (in any project), or no `claude`. */
export const noAgentSessions = (list: AgentsList): boolean =>
  list.kind !== "sessions" || list.sessions.length === 0;

export const AGENTS_BACKOFF: NonNullable<SourceOptions<AgentsList>["backoff"]> = {
  idle: noAgentSessions,
  after: 3,
  factor: 4,
};
