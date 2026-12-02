// Speed checks in the unit gate without a wall-clock budget (T-INV-70, STAB-05). The gate runs test files in parallel
// on a machine that may be busy with builds and other agents (load averages of 15-25 seen), so "under 50 ms" there
// measures the machine, not the code. A gate test instead compares the code's time with a calibration on the same
// data, measured alternately, so a busy moment slows both: the ratio stays put under load and still moves when the
// code does a different amount of work. Absolute budgets are checked by `npm run test:perf` (`*.perf.test.ts`).

/** The shortest of `runs` timings of `f`, in ms. */
export function bestTime(f: () => unknown, runs: number): number {
  let best = Infinity;
  for (let k = 0; k < runs; k++) {
    const start = performance.now();
    f();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

/**
 * How many times longer `work` takes than `reference`: the best of `runs` timings of each, taken alternately (after
 * one warm-up run of each).
 */
export function relativeCost(work: () => unknown, reference: () => unknown, runs = 7): number {
  work();
  reference();
  let w = Infinity;
  let r = Infinity;
  for (let k = 0; k < runs; k++) {
    w = Math.min(w, bestTime(work, 1));
    r = Math.min(r, bestTime(reference, 1));
  }
  const ratio = w / r;
  // KODARE_TIMING=1 prints the measurements (to calibrate a bound).
  if (
    (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
      .KODARE_TIMING
  )
    console.log(`relativeCost: ${w.toFixed(2)} ms / ${r.toFixed(2)} ms = ${ratio.toFixed(2)}`);
  return ratio;
}
