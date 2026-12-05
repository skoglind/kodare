/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { configDefaults } from "vitest/config";
import { buildInfo } from "./build/buildInfo.ts";
import { frozenPrototypeFix, frozenPrototypeFixForOptimizer } from "./build/frozenPrototypeFix.ts";
import { thirdPartyLicenses, workerLicenseCollector } from "./build/thirdPartyLicenses.ts";

/** The `.test.ts` files that need a DOM (window, document, DOMPurify, CodeMirror): they run in jsdom. */
const DOM_TESTS = [
  "src/diagnostics.test.ts",
  "src/dropGuard.test.ts",
  "src/terminal/TerminalFind.test.ts",
  "src/ui/appearance.test.ts",
  "src/ui/documents/blame.test.ts",
  "src/ui/documents/markdown/mermaid.test.ts",
  "src/ui/documents/markdown/render.test.ts",
  "src/ui/documents/markdown/wysiwyg/model.test.ts",
  "src/ui/explorer/dropTarget.test.ts",
  "src/ui/explorer/icons.test.ts",
  "src/ui/focusReturn.test.ts",
  "src/ui/panelFocus.test.ts",
  "src/ui/statusbarActions.test.ts",
];

// Tauri expects a fixed dev-server port and must not have the screen cleared.
export default defineConfig({
  plugins: [frozenPrototypeFix(), react(), thirdPartyLicenses()],
  // The version, build number and commit the statusbar and About show (T-UI-02, T-UI-03, D-153).
  define: { __APP_BUILD__: JSON.stringify(buildInfo()) },
  clearScreen: false,
  // `tauri dev`: the dependency optimizer pre-bundles Mermaid and friends without running the plugin above, so it gets
  // the same rewrites (D-020, F-T-M3-09-03). xterm is not pre-bundled at all.
  optimizeDeps: {
    exclude: ["@xterm/xterm", "@xterm/addon-webgl"],
    rolldownOptions: { plugins: [frozenPrototypeFixForOptimizer()] },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    watch: { ignored: ["**/src-tauri/**", "**/workspace/**", "**/.kodare/**"] },
  },
  build: {
    target: "es2022",
    // Start-up (T-INV-71, STAB-21): each window's root is its own chunk (src/main.tsx) and the Documents panel loads
    // after the first paint (src/ui/ProjectView.tsx). CodeMirror and its grammars are one chunk of their own, loaded
    // only by what shows an editor or highlighted code; left to itself the bundler puts them into the chunk every
    // window loads. The legacy grammars stay one small chunk each, on first use (grammars.ts).
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "editor",
              test: /node_modules[\\/](@codemirror[\\/](?!legacy-modes)|@lezer[\\/]|@marijn[\\/]|style-mod[\\/]|crelt[\\/]|w3c-keyname[\\/])/,
            },
          ],
        },
      },
    },
  },
  // The JavaScript formatter's worker (T-M4-13) loads Prettier lazily: it needs module workers (code splitting).
  worker: { format: "es", plugins: () => [workerLicenseCollector()] },
  // Two projects (T-INV-70, STAB-08): `unit` runs the `.test.ts` files in Node, `dom` the components (`.test.tsx`)
  // and the `.test.ts` files that need a DOM in jsdom, which costs about a second per file. A new `.test.ts` that
  // fails with "document is not defined" belongs in DOM_TESTS. Timing budgets live in `*.perf.test.ts`, which only
  // `npm run test:perf` runs (vitest.perf.config.ts, STAB-05).
  test: {
    // `npm run test:coverage` (T-INV-70, STAB-07): a report of what the tests run, without a threshold, to find
    // untested modules by measurement; CI publishes it as an artifact.
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/**/*.testkit.ts", "src/test/**"],
      reporter: ["text-summary", "html", "lcov"],
      reportsDirectory: "coverage/frontend",
    },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
          exclude: [...configDefaults.exclude, ...DOM_TESTS, "**/*.perf.test.ts"],
          // As Linux on every host, also a macOS runner (src/test/linuxPlatform.ts).
          setupFiles: ["src/test/linuxPlatform.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: ["src/**/*.test.tsx", ...DOM_TESTS],
          // KODARE_TEST_BUSY=1: as on a busy machine (src/test/busyClock.ts).
          setupFiles: [
            ...(process.env.KODARE_TEST_BUSY ? ["src/test/busyClock.ts"] : []),
            "src/test/setup.ts",
          ],
          // A component test takes milliseconds; a machine at a load average of 20-36 can stretch one to seconds.
          testTimeout: 15_000,
        },
      },
    ],
  },
});
