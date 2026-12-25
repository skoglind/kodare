// Website and manual screenshots: a Kodare binary (SHOTS_APP, from build/site-screenshots.sh) on
// the hidden KWin display, with the demo projects of shots/demo.ts and the real Claude Code, logged
// in with the user's account. SHOTS_JIRA=1 needs a test-support build.
// HOME is the real one: Claude Code uses the user's login, and the demo projects show as
// ~/projects/…. That folder must not exist yet (or hold this run's marker file); the script removes
// it.
// E2E_HOME=$HOME E2E_TMP_DIR=… SHOTS_APP=<…/kodare> SHOTS_OUT=<dir> [SHOTS_JIRA=1] npx wdio run
// e2e/shots.conf.ts
// Without E2E_HOME it is a rehearsal (`npm run shots:rehearse`): the E2E build, a temporary HOME, and no Claude Code, so
// every step that needs none is tried without the user's account.
import { appendFileSync, chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  config as base,
  startVirtualDisplay,
  stopVirtualDisplay,
  writeKnownFolders,
} from "./wdio.conf";
import { keepClaudeTheme } from "./claudeTheme";
import { E2E_APPLICATION, E2E_BIN, E2E_TMP } from "./paths";
import { DEMO_ENTRIES, makeDemoProjects } from "./shots/demo";
import { JIRA_DEMO_BASE, JIRA_DEMO_EMAIL, JIRA_DEMO_SITE, JIRA_DEMO_TOKEN } from "./shots/jiraDemo";

export const REAL_CLAUDE = process.env.E2E_HOME !== undefined;
if (REAL_CLAUDE && process.env.E2E_HOME !== homedir())
  throw new Error("E2E_HOME must be the real HOME for the screenshots");
const app = process.env.SHOTS_APP ?? (REAL_CLAUDE ? undefined : E2E_APPLICATION);
if (!app || !existsSync(app)) throw new Error("SHOTS_APP must name a kodare binary");
export const JIRA = !REAL_CLAUDE || process.env.SHOTS_JIRA === "1";
export const DEMO_ROOT = join(REAL_CLAUDE ? homedir() : join(E2E_TMP, "home"), "projects");
const DEMO_MARKER = join(DEMO_ROOT, ".kodare-screenshots");
const AURORA = join(DEMO_ROOT, "aurora");
const NIMBUS = join(DEMO_ROOT, "nimbus");
const CIRRUS = join(DEMO_ROOT, "cirrus");
const claude = spawnSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim();

let restoreClaudeTheme = () => {};

export const config: WebdriverIO.Config = {
  ...base,
  specs: ["./shots/*.shots.ts"],
  capabilities: [
    {
      // @ts-expect-error tauri-specific capability understood by tauri-driver
      "tauri:options": { application: app, args: [AURORA, CIRRUS, NIMBUS] },
    },
  ],
  mochaOpts: { ui: "bdd", timeout: 300_000, bail: true },

  async onPrepare() {
    // wdio runs the specs even when this hook throws.
    if (existsSync(DEMO_ROOT) && !existsSync(DEMO_MARKER)) {
      console.error(
        `shots: ${DEMO_ROOT} exists and was not made by the screenshot run: move it away first`,
      );
      process.exit(1);
    }
    if ((process.env.E2E_DISPLAY ?? "virtual") === "virtual") await startVirtualDisplay();
    if (REAL_CLAUDE) restoreClaudeTheme = keepClaudeTheme();
  },
  onComplete() {
    stopVirtualDisplay();
    restoreClaudeTheme();
  },

  async beforeSession(...args) {
    // A small, quick model for the demo question (the environment reaches the app's terminals).
    process.env.ANTHROPIC_MODEL = "haiku";
    // Its updater points the user's ~/.local/bin/claude at the temporary XDG_DATA_HOME, which is
    // then deleted.
    process.env.DISABLE_AUTOUPDATER = "1";
    // Set here: wdio.conf.ts removes every KODARE_ variable when it loads.
    if (JIRA) {
      process.env.KODARE_E2E_JIRA_BASE = JIRA_DEMO_BASE;
      process.env.KODARE_JIRA_TOKEN = JIRA_DEMO_TOKEN;
    }
    await (base.beforeSession as (...a: unknown[]) => Promise<void>)(...args);
    // The base hook's stand-in would shadow the real Claude Code.
    if (REAL_CLAUDE && claude) rmSync(join(E2E_BIN, "claude"), { force: true });
    if (existsSync(DEMO_ROOT) && !existsSync(DEMO_MARKER))
      throw new Error(`${DEMO_ROOT} was not made by the screenshot run; nothing is removed`);
    for (const name of DEMO_ENTRIES)
      rmSync(join(DEMO_ROOT, name), { recursive: true, force: true });
    mkdirSync(DEMO_ROOT, { recursive: true });
    writeFileSync(
      DEMO_MARKER,
      "Demo projects of Kodare's screenshot run (build/site-screenshots.sh); safe to delete.\n",
    );
    makeDemoProjects(DEMO_ROOT, {
      decision: join(dirname(app), "kodare-decision"),
      task: join(dirname(app), "kodare-task"),
    });
    // The default permission mode, whatever the user's settings say. Kept out of the demo's Git
    // changes.
    mkdirSync(join(AURORA, ".claude"), { recursive: true });
    writeFileSync(
      join(AURORA, ".claude/settings.local.json"),
      JSON.stringify({ permissions: { defaultMode: "default" } }),
    );
    appendFileSync(join(AURORA, ".git/info/exclude"), ".claude/settings.local.json\n");
    // Opened before: their terminals start without the gate's question.
    writeKnownFolders([AURORA, CIRRUS, NIMBUS]);
    // No account usage in the pictures: the statusline cannot write its account-wide snapshot where
    // a folder stands, so the statusbar shows "Usage N/A".
    mkdirSync(join(E2E_TMP, "run/kodare/claude-usage.json"), { recursive: true, mode: 0o700 });
    chmodSync(join(E2E_TMP, "run/kodare"), 0o700);
    mkdirSync(join(E2E_TMP, "config/kodare"), { recursive: true });
    writeFileSync(
      join(E2E_TMP, "config/kodare/settings.json"),
      JSON.stringify({
        // Whatever the desktop says; the last picture switches to light.
        appearance: { theme: "dark" },
        // No worklog resume line: the picture shows one short question instead.
        claude: {
          autoInstall: false,
          resumeFromWorklog: false,
        },
        // The token comes from the environment; the requests go to the fake.
        ...(JIRA ? { jira: { url: JIRA_DEMO_SITE, email: JIRA_DEMO_EMAIL } } : {}),
        // No GitHub widget (the demo has no GitHub remote) and no account usage.
        workspace: {
          widgets: [
            { id: "git", visible: true },
            { id: "claude", visible: true },
            { id: "github", visible: false },
            { id: "usage", visible: false },
          ],
        },
      }),
    );
  },

  async before() {
    // The last argument is shown first.
    await $(".project[aria-label='nimbus']:not([hidden])").waitForExist({ timeout: 20_000 });
    await browser.setWindowSize(1600, 1000).catch(() => undefined);
  },
};
