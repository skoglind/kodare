// Website and manual screenshots (T-PUB-09, DEC-000011, TASK-000133): a Kodare binary passed as SHOTS_APP — the
// RELEASED one (an RPM unpacked by build/site-screenshots.sh) or a local build (`--app`) — on the hidden KWin display,
// with the demo projects of e2e/shots/demo.ts and the real Claude Code logged in with the user's account. Not part of
// `npm run e2e`.
//
// SHOTS_JIRA=1 (a test-support build only, which build/site-screenshots.sh passes with `--app`): the app gets the Jira
// switch of the E2E build and a demo token, and the spec serves made-up issues to the real Jira tab
// (e2e/shots/jiraDemo.ts). Without it there is no Jira picture.
//
// HOME is the real one (E2E_HOME): Claude Code then uses the user's login, and Kodare and Claude Code both show the
// demo projects as ~/projects/… (Kodare shortens /home/<name>, whatever HOME is). Kodare's own state still goes to
// the temporary XDG folders. The demo projects are created in ~/projects, which must not exist yet (or be one this
// run made: the marker file); build/site-screenshots.sh removes them afterwards.
//
//   E2E_HOME=$HOME E2E_TMP_DIR=… SHOTS_APP=<…/kodare> SHOTS_OUT=<dir> [SHOTS_JIRA=1] npx wdio run e2e/shots.conf.ts
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  config as base,
  startVirtualDisplay,
  stopVirtualDisplay,
  writeKnownFolders,
} from "./wdio.conf";
import { E2E_TMP } from "./paths";
import { DEMO_ENTRIES, makeDemoProjects } from "./shots/demo";
import { JIRA_DEMO_BASE, JIRA_DEMO_EMAIL, JIRA_DEMO_SITE, JIRA_DEMO_TOKEN } from "./shots/jiraDemo";

const app = process.env.SHOTS_APP;
if (!app || !existsSync(app)) throw new Error("SHOTS_APP must name a kodare binary");
if (process.env.E2E_HOME !== homedir())
  throw new Error("E2E_HOME must be the real HOME for the screenshots");
export const DEMO_ROOT = join(homedir(), "projects");
export const DEMO_MARKER = join(DEMO_ROOT, ".kodare-screenshots");
const AURORA = join(DEMO_ROOT, "aurora");
const NIMBUS = join(DEMO_ROOT, "nimbus");
const CIRRUS = join(DEMO_ROOT, "cirrus");
const claude = spawnSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim();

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
    // wdio runs the specs even when this hook throws: a refusal ends the process.
    if (existsSync(DEMO_ROOT) && !existsSync(DEMO_MARKER)) {
      console.error(
        `shots: ${DEMO_ROOT} exists and was not made by the screenshot run: move it away first`,
      );
      process.exit(1);
    }
    if ((process.env.E2E_DISPLAY ?? "virtual") === "virtual") await startVirtualDisplay();
  },
  onComplete() {
    stopVirtualDisplay();
  },

  async beforeSession(...args) {
    // The base hook makes the temporary XDG folders and starts tauri-driver; the app itself starts with the session,
    // after this hook, so the projects and settings below are in place by then.
    // A small, quick model for the one demo question (the environment reaches the app's terminals).
    process.env.ANTHROPIC_MODEL = "haiku";
    // Never let Claude Code's updater run here: with the temporary XDG_DATA_HOME it re-pointed the user's
    // ~/.local/bin/claude at a copy in the temporary folder, which is then deleted (2026-11-28).
    process.env.DISABLE_AUTOUPDATER = "1";
    // The Jira picture (a test-support build only): the switch to the spec's fake and its demo token, given the way
    // jira.e2e.ts gives them (wdio.conf.ts removes every KODARE_ variable when it loads; this hook runs after).
    if (process.env.SHOTS_JIRA === "1") {
      process.env.KODARE_E2E_JIRA_BASE = JIRA_DEMO_BASE;
      process.env.KODARE_JIRA_TOKEN = JIRA_DEMO_TOKEN;
    }
    await (base.beforeSession as (...a: unknown[]) => Promise<void>)(...args);
    if (existsSync(DEMO_ROOT) && !existsSync(DEMO_MARKER))
      throw new Error(`${DEMO_ROOT} was not made by the screenshot run; nothing is removed`);
    for (const name of DEMO_ENTRIES)
      rmSync(join(DEMO_ROOT, name), { recursive: true, force: true });
    mkdirSync(DEMO_ROOT, { recursive: true });
    writeFileSync(
      DEMO_MARKER,
      "Demo projects of Kodare's screenshot run (build/site-screenshots.sh); safe to delete.\n",
    );
    // The tasks and decisions are made with the CLIs beside the app, as Claude Code makes them.
    makeDemoProjects(DEMO_ROOT, {
      decision: join(dirname(app), "kodare-decision"),
      task: join(dirname(app), "kodare-task"),
    });
    // The demo projects were "opened before" (T-INV-11): their terminals start without the gate's question.
    writeKnownFolders([AURORA, CIRRUS, NIMBUS]);
    // No account usage in the screenshots (DEC-000012): the statusline cannot write Kodare's account-wide usage
    // snapshot when a folder stands in its place, so the statusbar shows "Usage N/A". The per-terminal snapshot
    // (model, effort, context in the Claude widget) is a different file and still works.
    mkdirSync(join(E2E_TMP, "run/kodare/claude-usage.json"), { recursive: true, mode: 0o700 });
    chmodSync(join(E2E_TMP, "run/kodare"), 0o700);
    mkdirSync(join(E2E_TMP, "config/kodare"), { recursive: true });
    writeFileSync(
      join(E2E_TMP, "config/kodare/settings.json"),
      JSON.stringify({
        // The site's and the manual's pictures are dark (DEC-000017 `site_shots`), whatever the desktop says; the last
        // one (appearance-light, for the manual) switches to light.
        appearance: { theme: "dark" },
        // No worklog resume line: the screenshot shows one short question instead.
        claude: {
          autoStart: !!claude,
          autoInstall: false,
          path: claude || undefined,
          resumeFromWorklog: false,
          // HOME is the real one here: the switch to light must not change the user's own Claude Code theme.
          followTheme: false,
          // Claude Code's own permission mode, whatever the user's settings say (no "auto mode" line, no tool run
          // without a question).
          args: ["--permission-mode", "default"],
        },
        // No "Kodare: DEC-… answered" line: the run answers a decision, and Claude Code would take a turn on it.
        decisions: { tellClaude: false },
        // The Jira picture: the site and e-mail (the token comes from the environment; the requests go to the fake).
        ...(process.env.SHOTS_JIRA === "1"
          ? { jira: { url: JIRA_DEMO_SITE, email: JIRA_DEMO_EMAIL } }
          : {}),
        // The widgets of the pictures: no GitHub widget (the demo has no GitHub remote) and no Agents widget (it
        // counts the user's own Claude Code sessions of other folders).
        workspace: {
          widgets: [
            { id: "decisions", visible: true },
            { id: "tasks", visible: true },
            { id: "git", visible: true },
            { id: "claude", visible: true },
            { id: "github", visible: false },
            { id: "agents", visible: false },
          ],
        },
      }),
    );
  },

  async before() {
    // The app opens aurora, then shows nimbus (the last argument).
    await $(".project[aria-label='nimbus']:not([hidden])").waitForExist({ timeout: 20_000 });
    await browser.setWindowSize(1600, 1000).catch(() => undefined);
  },
};
