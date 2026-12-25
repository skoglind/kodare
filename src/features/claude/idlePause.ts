import { whenText } from "../../text/when";

export const pausedTitle = (at: number, agent: string, now = Date.now()): string =>
  `paused: ${agent} saved its status ${whenText(at, new Date(now))}, safe to close`;
