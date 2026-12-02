// Paths shared by the E2E configuration and the specs. Everything lives under e2e/.tmp, which is recreated per run.
import { join, resolve } from "node:path";

export const E2E_ROOT = resolve(import.meta.dirname, "..");
/** `E2E_TMP_DIR` moves it (the screenshot run uses a neutral path, T-PUB-09: absolute paths can show in a terminal). */
export const E2E_TMP = process.env.E2E_TMP_DIR ?? join(E2E_ROOT, "e2e/.tmp");
/** Debug build under test, in its own cargo target dir so a normal `cargo build` never replaces it. */
export const E2E_TARGET_DIR = join(E2E_ROOT, "src-tauri/target/e2e");
export const E2E_APPLICATION = join(E2E_TARGET_DIR, "debug/kodare");
/** The decision CLI of the same build (T-M7-07), as Claude Code runs it next to Kodare. */
export const E2E_DECISION_CLI = join(E2E_TARGET_DIR, "debug/kodare-decision");
/** The task CLI of the same build (T-TASK-g), as Claude Code runs it next to Kodare. */
export const E2E_TASK_CLI = join(E2E_TARGET_DIR, "debug/kodare-task");
/** Project folders for the specs; the first launch gets alpha and beta as arguments (`kodare alpha beta`). */
export const E2E_PROJECTS = ["alpha", "beta", "gamma"].map((n) => join(E2E_TMP, "projects", n));

/**
 * Programs put first on the app's `PATH` (T-INV-47, D-264): empty unless a spec writes a fake there (github.e2e.ts's
 * `gh`), so no spec ever runs the user's own `gh` against GitHub.
 */
export const E2E_BIN = join(E2E_TMP, "bin");
/** The app's stdout and stderr (through tauri-driver), also shown on the console: jira.e2e.ts sweeps it. */
export const E2E_APP_OUTPUT = join(E2E_TMP, "app-output.log");

/**
 * The fake Jira of jira.e2e.ts (T-INV-47, D-264): a local server the spec runs. The E2E build (Cargo feature
 * `test-support`) sends every Jira request there when started with `KODARE_E2E_JIRA_BASE`.
 */
export const E2E_JIRA_PORT = 4471;
export const E2E_JIRA_BASE = `http://127.0.0.1:${E2E_JIRA_PORT}`;
/** The Jira site the settings name: `.invalid` never resolves (RFC 2606), so a build without the switch reaches no one. */
export const E2E_JIRA_SITE = "https://jira.e2e.invalid";
export const E2E_JIRA_EMAIL = "e2e@example.com";
/**
 * The canary token (SEC-14, D-265): the app gets it only as `KODARE_JIRA_TOKEN`, and jira.e2e.ts proves it never
 * reaches a file, the app's output, the page or an IPC answer. Put together at run time, so the sources hold no
 * token shape (gitleaks, the export check).
 */
export const E2E_JIRA_TOKEN = ["ATATT3x", "E2Ecanary", "Jira", "7d1f0c9a3b5e"].join("-");
/** Whether `spec` (a path or file URL wdio passes to the hooks) is the Jira spec, which gets the token and the fake. */
export const isJiraSpec = (spec: string) => /[/\\]jira\.e2e\.ts$/.test(spec);
