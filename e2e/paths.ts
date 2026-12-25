// Paths the configuration and the specs share: all under E2E_TMP, one folder per shard, made anew
// for each spec.
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { SHARD } from "./shards";

export const E2E_ROOT = resolve(import.meta.dirname, "..");
/** The first shard has the plain path, the others `<path>-2`, `<path>-3`. */
export const shardPath = (path: string, shard: number) =>
  shard === 0 ? path : `${path}-${shard + 1}`;
/** Of the first shard. */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 4444);
/**
 * Outside every repository: Git and the CLIs look for `.git` and `.kodare/` upwards, so a project
 * below this one would show its changes and AI workspace. The same holds for `E2E_TMP_DIR`.
 */
export const tmpOf = (shard: number) =>
  shardPath(
    process.env.E2E_TMP_DIR ?? join(tmpdir(), `kodare-e2e-tmp-${userInfo().uid}-${E2E_PORT}`),
    shard,
  );
export const E2E_TMP = tmpOf(SHARD);
/** Its own, so a normal `cargo build` never replaces the build under test. */
export const E2E_TARGET_DIR = join(E2E_ROOT, "src-tauri/target/e2e");
export const E2E_APPLICATION = join(E2E_TARGET_DIR, "debug/kodare");
export const E2E_SERVICE = join(E2E_TARGET_DIR, "debug/kodare-service");
export const E2E_DECISION_CLI = join(E2E_TARGET_DIR, "debug/kodare-decision");
export const E2E_TASK_CLI = join(E2E_TARGET_DIR, "debug/kodare-task");
/** The first launch gets alpha and beta (`kodare alpha beta`). */
export const projectsOf = (shard: number) =>
  ["alpha", "beta", "gamma"].map((n) => join(tmpOf(shard), "projects", n));
export const E2E_PROJECTS = projectsOf(SHARD);
/** The AI workspace in a project, as new projects get it: the folder's name and what `.kodare/settings.json` says of it. */
export const AIWS_DIR = ".kodare";
export const AIWS_SETTINGS = { aiWorkspace: { directory: AIWS_DIR } };

/** First on the app's `PATH`: stand-ins for `claude` and `gh`, so no spec runs the user's own. */
export const E2E_BIN = join(E2E_TMP, "bin");
/** Its stdout and stderr, through tauri-driver. */
export const E2E_APP_OUTPUT = join(E2E_TMP, "app-output.log");

/**
 * The fake Jira the spec runs. Only a build with the Cargo feature `test-support` sends its
 * requests there, when started with `KODARE_E2E_JIRA_BASE`.
 */
export const E2E_JIRA_PORT = 4471;
export const E2E_JIRA_BASE = `http://127.0.0.1:${E2E_JIRA_PORT}`;
/** `.invalid` never resolves (RFC 2606): a build without the switch reaches no one. */
export const E2E_JIRA_SITE = "https://jira.e2e.invalid";
export const E2E_JIRA_EMAIL = "e2e@example.com";
/**
 * The canary jira-token.e2e.ts looks for in all that Kodare writes. Put together at run time, so the
 * sources hold no token shape for the secret scan.
 */
export const E2E_JIRA_TOKEN = ["ATATT3x", "E2Ecanary", "Jira", "7d1f0c9a3b5e"].join("-");
/** `spec`: a path or a file URL. */
export const isJiraSpec = (spec: string) => /[/\\]jira-token\.e2e\.ts$/.test(spec);
