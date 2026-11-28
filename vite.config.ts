/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { buildInfo } from "./build/buildInfo.ts";
import { frozenPrototypeFix, frozenPrototypeFixForOptimizer } from "./build/frozenPrototypeFix.ts";
import { thirdPartyLicenses, workerLicenseCollector } from "./build/thirdPartyLicenses.ts";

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
    watch: { ignored: ["**/src-tauri/**", "**/workspace/**"] },
  },
  build: {
    target: "es2022",
  },
  // The JavaScript formatter's worker (T-M4-13) loads Prettier lazily: it needs module workers (code splitting).
  worker: { format: "es", plugins: () => [workerLicenseCollector()] },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.ts"],
    setupFiles: ["src/test/setup.ts"],
  },
});
