// Website and manual screenshots (T-PUB-09, DEC-000011): the RELEASED Kodare (an RPM unpacked by
// build/site-screenshots.sh, passed as SHOTS_APP) on the hidden KWin display, with the demo projects of
// e2e/shots/demo.ts and the real Claude Code logged in with the user's account. Not part of `npm run e2e`.
//
// HOME is the real one (E2E_HOME): Claude Code then uses the user's login, and Kodare and Claude Code both show the
// demo projects as ~/projects/… (Kodare shortens /home/<name>, whatever HOME is). Kodare's own state still goes to
// the temporary XDG folders. The demo projects are created in ~/projects, which must not exist yet (or be one this
// run made: the marker file); build/site-screenshots.sh removes them afterwards.
//
//   E2E_HOME=$HOME E2E_TMP_DIR=… SHOTS_APP=<…/usr/bin/kodare> SHOTS_OUT=<dir> npx wdio run e2e/shots.conf.ts
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  config as base,
  startVirtualDisplay,
  stopVirtualDisplay,
  writeKnownFolders,
} from "./wdio.conf";
import { E2E_TMP } from "./paths";
import { makeDemoProjects } from "./shots/demo";

const app = process.env.SHOTS_APP;
if (!app || !existsSync(app)) throw new Error("SHOTS_APP must name the released kodare binary");
if (process.env.E2E_HOME !== homedir())
  throw new Error("E2E_HOME must be the real HOME for the screenshots");
export const DEMO_ROOT = join(homedir(), "projects");
export const DEMO_MARKER = join(DEMO_ROOT, ".kodare-screenshots");
const AURORA = join(DEMO_ROOT, "aurora");
const NIMBUS = join(DEMO_ROOT, "nimbus");
const claude = spawnSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim();

export const config: WebdriverIO.Config = {
  ...base,
  specs: ["./shots/*.shots.ts"],
  capabilities: [
    {
      // @ts-expect-error tauri-specific capability understood by tauri-driver
      "tauri:options": { application: app, args: [AURORA, NIMBUS] },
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
    await (base.beforeSession as (...a: unknown[]) => Promise<void>)(...args);
    if (existsSync(DEMO_ROOT) && !existsSync(DEMO_MARKER))
      throw new Error(`${DEMO_ROOT} was not made by the screenshot run; nothing is removed`);
    rmSync(AURORA, { recursive: true, force: true });
    rmSync(NIMBUS, { recursive: true, force: true });
    mkdirSync(DEMO_ROOT, { recursive: true });
    writeFileSync(
      DEMO_MARKER,
      "Demo projects of Kodare's screenshot run (build/site-screenshots.sh); safe to delete.\n",
    );
    makeDemoProjects(DEMO_ROOT);
    // The demo projects were "opened before" (T-INV-11): their terminals start without the gate's question.
    writeKnownFolders([AURORA, NIMBUS]);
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
