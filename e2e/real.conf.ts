// Runs against the REAL Claude Code, logged in with the user's account (TASK-000086): what a fake cannot show — how
// Kodare's typing into Claude Code behaves with Claude Code's own screens and hooks. Not part of `npm run e2e`;
// costs a few small requests (the model is Haiku).
//
// HOME is the real one (E2E_HOME), as in the screenshot run (shots.conf.ts): Claude Code uses the user's login.
// Kodare's own state goes to the temporary XDG folders; the test project is made under E2E_TMP and removed with it.
// Claude Code keeps its transcript of the run in ~/.claude/projects/<the project's path>, which the run removes.
//
//   E2E_HOME=$HOME E2E_TMP_DIR=/tmp/… [REAL_APP=<kodare binary>] npx wdio run e2e/real.conf.ts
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
import { E2E_APPLICATION, E2E_TMP } from "./paths";

if (process.env.E2E_HOME !== homedir())
  throw new Error("E2E_HOME must be the real HOME: the run uses the real, logged-in Claude Code");
const app = process.env.REAL_APP ?? E2E_APPLICATION;
const claude = spawnSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim();
if (!claude) throw new Error("claude is not on PATH");
/** The test project: a folder new to Kodare and to Claude Code — a new path per run (Claude Code remembers the
 * folders it was told to trust), the same in the launcher and in its worker (a child of the launcher). */
const run = process.env.WDIO_WORKER_ID ? process.ppid : process.pid;
export const REAL_PROJECT = join(E2E_TMP, "real", `tally-${run}`);
/** Where Claude Code keeps the project's transcripts (its path with / and . as -). */
const transcripts = join(homedir(), ".claude/projects", REAL_PROJECT.replace(/[/.]/g, "-"));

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
  },
  onComplete() {
    stopVirtualDisplay();
    rmSync(transcripts, { recursive: true, force: true });
  },

  async beforeSession(...args) {
    process.env.ANTHROPIC_MODEL = "haiku";
    // Never let Claude Code's updater run here (it re-pointed ~/.local/bin/claude once, see shots.conf.ts).
    process.env.DISABLE_AUTOUPDATER = "1";
    await (base.beforeSession as (...a: unknown[]) => Promise<void>)(...args);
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
    // Not opened before: the terminal gate asks, and "Trust and start" trusts the project (D-135) before Claude Code
    // starts, so it gets the worklog's resume line — as in the user's run.
    writeKnownFolders([]);
    mkdirSync(join(E2E_TMP, "config/kodare"), { recursive: true });
    writeFileSync(
      join(E2E_TMP, "config/kodare/settings.json"),
      JSON.stringify({
        appearance: { theme: "dark" },
        // As the user has it: Claude Code starts in the upper terminal with the worklog's resume line.
        claude: {
          autoStart: true,
          autoInstall: false,
          path: claude,
          resumeFromWorklog: true,
          followTheme: false,
        },
      }),
    );
  },
};
