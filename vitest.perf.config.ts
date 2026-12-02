// `npm run test:perf` (T-INV-70, STAB-05): the wall-clock budgets (`*.perf.test.ts`), kept out of the unit gate
// (vite.config.ts), where parallel test files and a busy machine made them fail now and then. One file at a time, in
// Node; run it on an otherwise quiet machine. CI runs it as a step of its own (.github/workflows/ci.yml).
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "perf",
    environment: "node",
    include: ["src/**/*.perf.test.ts"],
    fileParallelism: false,
  },
});
