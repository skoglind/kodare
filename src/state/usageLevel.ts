import type { UsageSnapshot } from "../ipc/types";

/** In percent of a window. */
export const USAGE_NEAR = 80;
export const USAGE_FULL = 95;

/** Then its number may be outdated. */
export const hasReset = (s: UsageSnapshot, w: UsageSnapshot["fiveHour"], now: number): boolean => {
  const reset = w && w.resetsAt !== null ? w.resetsAt * 1000 : null;
  return reset !== null && now > reset && s.capturedAt < reset;
};
