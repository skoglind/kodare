/**
 * Start-up output (prompt, motd, a first screen) is not unseen output. The start-up ends at the first pause of
 * OUTPUT_QUIET_MS after the first output, at the latest OUTPUT_SETTLE_MAX_MS after the spawn result: slow prompts
 * and programs that are silent before they draw are covered.
 */
const OUTPUT_QUIET_MS = 400;
const OUTPUT_SETTLE_MAX_MS = 5000;

interface StartupOutput {
  spawned(now: number): void;
  /** Whether the start-up is over, so that this output counts as unseen. */
  output(now: number): boolean;
}

export function createStartupOutput(): StartupOutput {
  let spawnedAt: number | null = null;
  let lastOutputAt: number | null = null;
  let settled = false;
  return {
    spawned(now) {
      spawnedAt = now;
    },
    output(now) {
      if (!settled && spawnedAt !== null) {
        settled =
          (lastOutputAt !== null && now - lastOutputAt >= OUTPUT_QUIET_MS) ||
          now - spawnedAt >= OUTPUT_SETTLE_MAX_MS;
      }
      lastOutputAt = now;
      return settled;
    },
  };
}
