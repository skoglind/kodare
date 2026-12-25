// Runs against the REAL Claude Code, logged in with the user's account: how Kodare's typing behaves
// with its own screens and hooks. Not part of `npm run e2e`; costs a few small requests (Haiku).
// HOME is the real one; Kodare's own state goes to the temporary XDG folders. Claude Code keeps its
// transcript in ~/.claude/projects/<the project's path>, which the run removes.
// [REAL_APP=<kodare binary>] npm run e2e:real
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  config as base,
  startVirtualDisplay,
  stopVirtualDisplay,
  writeKnownFolders,
} from "./wdio.conf";
import { keepClaudeTheme } from "./claudeTheme";
import { E2E_APPLICATION, E2E_BIN, E2E_TMP } from "./paths";

if (process.env.E2E_HOME !== homedir())
  throw new Error("E2E_HOME must be the real HOME: the run uses the real, logged-in Claude Code");
const app = process.env.REAL_APP ?? E2E_APPLICATION;
const claude = spawnSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim();
if (!claude) throw new Error("claude is not on PATH");
/**
 * A new path per run, as Claude Code remembers the folders it was told to trust; the same in the
 * launcher and its worker (a child of it).
 */
const run = process.env.WDIO_WORKER_ID ? process.ppid : process.pid;
export const REAL_PROJECT = join(E2E_TMP, "real", `tally-${run}`);
/** Its path with / and . as -. */
const transcripts = join(homedir(), ".claude/projects", REAL_PROJECT.replace(/[/.]/g, "-"));

let restoreClaudeTheme = () => {};

export const config: WebdriverIO.Config = {
  ...base,
  specs: ["./real/*.real.ts"],
  capabilities: [
    {
      // @ts-expect-error tauri-specific capability understood by tauri-driver
      "tauri:options": { application: app, args: [REAL_PROJECT] },
    },
  ],
  mochaOpts: { ui: "bdd", timeout: 600_000, bail: true },

  async onPrepare() {
    if (!existsSync(app)) {
      console.error(`real: no app at ${app} (build the E2E app first, or set REAL_APP)`);
      process.exit(1);
    }
    if ((process.env.E2E_DISPLAY ?? "virtual") === "virtual") await startVirtualDisplay();
    restoreClaudeTheme = keepClaudeTheme();
  },
  onComplete() {
    stopVirtualDisplay();
    restoreClaudeTheme();
    rmSync(transcripts, { recursive: true, force: true });
  },

  async beforeSession(...args) {
    process.env.ANTHROPIC_MODEL = "haiku";
    // Its updater points the user's ~/.local/bin/claude at the temporary XDG_DATA_HOME.
    process.env.DISABLE_AUTOUPDATER = "1";
    await (base.beforeSession as (...a: unknown[]) => Promise<void>)(...args);
    // The base hook's stand-in would shadow the real Claude Code.
    rmSync(join(E2E_BIN, "claude"), { force: true });
    rmSync(REAL_PROJECT, { recursive: true, force: true });
    mkdirSync(join(REAL_PROJECT, "src/tally"), { recursive: true });
    writeFileSync(join(REAL_PROJECT, "README.md"), "# tally\n\nCounts words in text files.\n");
    writeFileSync(
      join(REAL_PROJECT, "src/tally/__init__.py"),
      "def count(text: str) -> int:\n    return len(text.split())\n",
    );
    spawnSync("git", ["init", "-q"], { cwd: REAL_PROJECT });
    spawnSync("git", ["add", "."], { cwd: REAL_PROJECT });
    spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "first"],
      { cwd: REAL_PROJECT },
    );
    // Not opened before: Kodare asks, and "Trust" lets Claude Code get the
    // worklog's resume line.
    writeKnownFolders([]);
    mkdirSync(join(E2E_TMP, "config/kodare"), { recursive: true });
    writeFileSync(
      join(E2E_TMP, "config/kodare/settings.json"),
      JSON.stringify({
        appearance: { theme: "dark" },
        claude: {
          autoInstall: false,
          resumeFromWorklog: true,
        },
      }),
    );
  },
};
