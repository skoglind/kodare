// Build-time constants (vite.config.ts `define`).

/** Kodare's version, build number and commit (build/buildInfo.ts, T-UI-02, T-UI-03). */
declare const __APP_BUILD__: {
  version: string;
  display: string;
  build: number;
  release: boolean;
  commit: string | null;
  dirty: boolean;
  date: string;
};
