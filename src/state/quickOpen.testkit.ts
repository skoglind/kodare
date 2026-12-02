// The large file lists of the quick-open speed checks (AC-M3-41 scale, F-T-M3-12-03), shared by the gate's relative
// check (quickOpen.test.ts) and the absolute budget (quickOpen.perf.test.ts).
import { prepare, type PreparedList } from "./quickOpen";

/** 50 000 deep `node_modules/.pnpm` paths (about 150 characters each). */
export const deepPaths = (): PreparedList =>
  prepare(
    Array.from(
      { length: 50_000 },
      (_, i) =>
        `node_modules/.pnpm/@babel+plugin-transform-modules-commonjs@7.${i % 50}.0_@babel+core@7.${i % 20}.0/node_modules/@babel/plugin-transform-modules-commonjs/lib/file_${i}.js`,
    ),
  );

/** 50 000 short source paths. */
export const shortPaths = (): PreparedList =>
  prepare(
    Array.from({ length: 50_000 }, (_, i) => `src/module${i % 97}/sub${i % 13}/file_${i}.ts`),
  );

/**
 * The calibration: one plain subsequence test of `q` against every path, the least any matcher must do. Returns the
 * number of paths that hold `q`.
 */
export function linearScan(list: PreparedList, q: string): number {
  let n = 0;
  for (const s of list.lower) {
    let qi = 0;
    for (let i = 0; i < s.length && qi < q.length; i++)
      if (s.charCodeAt(i) === q.charCodeAt(qi)) qi++;
    if (qi === q.length) n++;
  }
  return n;
}
