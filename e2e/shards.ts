// Which specs run beside each other: each shard is one WebdriverIO capability with
// `wdio:maxInstances: 1`, on its own ports, hidden display and folders.

/**
 * Seconds of each spec in a full run (the summary's "passing (…)"), to spread them evenly: measure
 * again when the shards end far apart. A new spec needs a line here.
 */
export const SPEC_SECONDS: Record<string, number> = {
  "claude-resumed": 17,
  "claude-told": 21,
  "conflict-and-close": 9,
  "documents-window": 19,
  "documents-window-crash": 10,
  "html-pages": 3,
  "jira-token": 2,
  "page-crash": 7,
  "page-limits": 6,
  "restart-keeps-text": 14,
  "start-and-end": 5,
  "terminal-service": 11,
  terminals: 7,
  "trust-gate": 8,
  "two-processes": 6,
};
/** Seconds around each spec. */
const START_STOP = 4;

/** The longest first, each to the shard with the least to do. */
export function shardSpecs(count: number): string[][] {
  const shards = Array.from({ length: count }, () => ({ total: 0, specs: [] as string[] }));
  const longest = Object.entries(SPEC_SECONDS).sort(([, a], [, b]) => b - a);
  for (const [name, seconds] of longest) {
    const least = shards.reduce((a, b) => (b.total < a.total ? b : a));
    least.specs.push(name);
    least.total += seconds + START_STOP;
  }
  return shards.map((s) => s.specs);
}

const MAX_SHARDS = 4;

/**
 * `E2E_SHARDS`, else four on the hidden KWin display. One when specs are named (WebdriverIO would
 * run them in every shard) and on the other displays: the user's desktop has one keyboard focus.
 */
export function shardCount(
  argv: string[] = process.argv,
  env: Record<string, string | undefined> = process.env,
): number {
  const asked = env.E2E_SHARDS === undefined ? undefined : Number(env.E2E_SHARDS);
  if (asked !== undefined && !(Number.isInteger(asked) && asked >= 1 && asked <= MAX_SHARDS))
    throw new Error(`E2E_SHARDS must be 1 to ${MAX_SHARDS}, not "${env.E2E_SHARDS}"`);
  const display = env.E2E_DISPLAY ?? "virtual";
  if (display === "host" || argv.some((a) => /^--(spec|suite)(=|$)/.test(a))) return 1;
  return asked ?? (display === "virtual" ? MAX_SHARDS : 1);
}

/** From 0: WebdriverIO names a worker `<capability>-<n>`. 0 in the launcher. */
export const SHARD = Number(process.env.WDIO_WORKER_ID?.split("-")[0] ?? 0);
