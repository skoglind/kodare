// The website and manual screenshots (T-PUB-09, DEC-000011), taken from the released Kodare (e2e/shots.conf.ts):
// overview, code, git-diff, workspace and decision in the dark theme, and last appearance-light (the overview in the
// light theme, for the manual only: DEC-000017 `site_shots`), as PNG in $SHOTS_OUT (build/site-screenshots.sh converts
// them).
// Claude Code is the real one, logged in with the user's account; it gets one short question about the demo project.
// The run follows Claude Code through Kodare's own hook state file, not fixed waits.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { E2E_TMP } from "../paths";

const OUT = process.env.SHOTS_OUT ?? join(E2E_TMP, "shots");
const APP = process.env.SHOTS_APP!;
const AURORA = join(homedir(), "projects/aurora");
const A = ".project[aria-label='aurora']";
const TREE = `${A} [role='tree'][aria-label='Files']`;
const row = (path: string) => $(`${TREE} [data-path='${path}']`);
const docTab = (id: string) => $(`${A} [role='tab'][data-doc-id='${id}']`);
const terminal = (role: "claude" | "personal") =>
  $(`${A} [data-terminal-role='${role}'] .terminal__xterm`);
const leftTab = (name: string) => $(A).$(`button=${name}`);

const DECISION = `schema_version: 1
title: Units for temperatures and wind speeds
category: interface
priority: normal
blocking: []
context:
  description: |
    \`aurora week\` prints Celsius and metres per second. Users abroad have asked for Fahrenheit and miles per hour.
  why_human_input: The default is visible to every user and hard to change later.
  impact: Decides the \`--units\` flag (next in the worklog).
  files:
    - path: src/main.rs
      line: 32
      note: where the week is printed
questions:
  - id: default_units
    header: Default
    prompt: Which units should Aurora use by default?
    type: single
    options:
      - id: metric
        label: Metric (°C, m/s)
        description: As today.
        preview:
          kind: code
          language: text
          content: |
            Mon        ☀    4°C    3 m/s
            Tue        ☂    6°C    4 m/s
      - id: locale
        label: From the locale
        description: Fahrenheit and mph where the locale uses them.
      - id: imperial
        label: Imperial (°F, mph)
  - id: flag
    header: Flag
    prompt: Add a \`--units\` flag to override the default?
    type: yes_no
recommendation:
  - question_id: default_units
    option_ids: [locale]
    rationale: Most users get their own units without a flag.
`;

/** The newest hook state of the project's Claude terminal (Kodare writes it under its runtime folder). */
function claudeState(): { state: string; event: string } | undefined {
  const dir = join(E2E_TMP, "run/kodare/pty");
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir).filter((f) => f.endsWith(".state.json"));
  for (const f of files) {
    try {
      const s = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (s.sessionId) return { state: s.state, event: s.event };
    } catch {
      // Being written.
    }
  }
  return undefined;
}

async function shot(name: string) {
  mkdirSync(OUT, { recursive: true });
  // Notices (decision, reload) would cover part of the window.
  for (const d of await $$(".notice__dismiss")) await d.click().catch(() => undefined);
  await browser.pause(800);
  await browser.saveScreenshot(join(OUT, `${name}.png`));
}

/** Types like a person: Claude Code's prompt drops keys that arrive all at once. */
async function typeIn(role: "claude" | "personal", text: string) {
  await terminal(role).click();
  for (const ch of text) {
    await browser.keys(ch);
    await browser.pause(35);
  }
  await browser.pause(300);
  await browser.keys("Enter");
}

async function openFile(path: string) {
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) {
    const folder = parts.slice(0, i).join("/");
    if ((await row(folder).getAttribute("aria-expanded")) !== "true") await row(folder).click();
  }
  await row(path).waitForExist({ timeout: 5_000 });
  await row(path).click();
  await docTab(path).waitForExist({ timeout: 5_000 });
}

describe("site screenshots of the released Kodare", () => {
  afterEach(async function () {
    if (this.currentTest?.state !== "failed") return;
    mkdirSync(OUT, { recursive: true });
    await browser.saveScreenshot(join(OUT, "failed.png")).catch(() => undefined);
    writeFileSync(join(OUT, "failed-state.json"), JSON.stringify(claudeState() ?? null));
  });

  before(async () => {
    await $(`.tab__label[title='${AURORA}']`).click();
    await $(`${A}:not([hidden])`).waitForExist({ timeout: 10_000 });
    await row("README.md").waitForExist({ timeout: 10_000 });
    // Kodare's own trust question would cover the top of the window: the demo project needs no trust. Since 26.4.0881
    // it is in the notice strip above the projects (before: a card in the project), so it is looked for anywhere.
    const notNow = $("button=Not now");
    if (await notNow.isExisting()) {
      await notNow.click();
      await notNow.waitForExist({ reverse: true, timeout: 5_000 });
    }
  });

  it("overview: Claude Code has summarized the project; the Personal terminal; the README", async () => {
    await openFile("docs/architecture.md");
    await openFile("README.md");
    // Claude Code asks once whether to trust the (new) folder: the default answer is yes.
    await browser.waitUntil(() => existsSync(join(E2E_TMP, "run/kodare/pty")), {
      timeout: 30_000,
      timeoutMsg: "Claude Code did not start in the upper terminal (no hook files)",
    });
    await browser.pause(6_000);
    await terminal("claude").click();
    // "No, exit" is the default answer: Down to "Yes, I trust this folder", then Enter.
    await browser.keys("ArrowDown");
    await browser.pause(300);
    await browser.keys("Enter");
    await browser.waitUntil(() => claudeState()?.state === "idle", {
      timeout: 60_000,
      timeoutMsg: "Claude Code did not reach its prompt (hook state)",
    });
    await typeIn("claude", "Summarize this project in two sentences");
    await browser.waitUntil(() => claudeState()?.state === "busy", { timeout: 30_000 });
    await browser.waitUntil(() => claudeState()?.event === "Stop", {
      timeout: 180_000,
      interval: 1_000,
      timeoutMsg: "Claude Code did not finish its answer",
    });
    // `clear` first: the terminal's "[New session in /home/<user>/…]" line would show the user name.
    await typeIn("personal", "clear");
    await typeIn("personal", "git log --oneline -3; git status --short");
    // Claude Code's usage note ("You've used N% of your weekly limit · resets <date> (<time zone>)") is account
    // detail beyond the model and plan. It goes after a while (gone by the next shot in 26.4.0881's run); the
    // terminal draws with WebGL, so its text cannot be read here: wait, and look at the picture (as for every one).
    await browser.pause(20_000);
    await shot("overview");
  });

  it("code: a Rust file with syntax highlighting", async () => {
    await openFile("src/forecast.rs");
    await $(`${A} .cm-content`).waitForExist({ timeout: 5_000 });
    await shot("code");
  });

  it("git-diff: the uncommitted change in the Diff mode", async () => {
    await $(`${A} .documents__modes`).$("button=Diff").click();
    await $(`${A} .documents__modes`).$("button=Diff").waitForEnabled({ timeout: 5_000 });
    await browser.pause(1_000);
    await shot("git-diff");
  });

  it("workspace: the Workspace tab with its widgets", async () => {
    await leftTab("Workspace").click();
    await $(`${A} section.widget[aria-labelledby$='-decisions-title']`).waitForDisplayed({
      timeout: 10_000,
    });
    const init = $(`${A} section.widget[aria-labelledby$='-decisions-title']`).$(
      "button=Create folders",
    );
    if (await init.isExisting()) {
      await init.click();
      await browser.waitUntil(() => existsSync(join(AURORA, "workspace/decisions/README.md")), {
        timeout: 10_000,
      });
    }
    const draft = join(E2E_TMP, "decision-draft.yaml");
    writeFileSync(draft, DECISION);
    const cli = join(dirname(APP), "kodare-decision");
    const r = spawnSync(cli, ["--dir", join(AURORA, "workspace/decisions"), "new", draft], {
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`kodare-decision new failed: ${r.stderr}`);
    await $(`${A} [data-decision-row='DEC-000001']`).waitForExist({ timeout: 10_000 });
    // Documents keeps the diff of the step before: the Files tree is hidden behind the Workspace tab.
    await shot("workspace");
  });

  it("decision: a decision with its options, a preview and Claude's recommendation", async () => {
    await $(`${A} [data-decision-row='DEC-000001']`).click();
    await $(`${A} .decision__doc`).waitForDisplayed({ timeout: 10_000 });
    const answer = $(`${A} .decision__doc`).$("button=Answer…");
    if (await answer.isExisting()) await answer.click();
    await browser.pause(800);
    await shot("decision");
  });

  it("appearance-light: the overview in the light theme, for the manual's Appearance section", async function () {
    // DEC-000017 `site_shots`: the site stays dark; the manual shows one light picture. A release from before the theme
    // setting (26.4.0373 and older) puts no `data-theme` on <html>: no picture, and build/site-screenshots.sh is told.
    if (!(await browser.execute(() => !!document.documentElement.dataset.theme))) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(join(OUT, "no-theme-setting"), "");
      this.skip();
    }
    // Back to the Files tab and the README, then light written to the settings file, as by hand (the global settings
    // watch switches the window).
    await leftTab("Files").click();
    await row("README.md").waitForDisplayed({ timeout: 10_000 });
    // The README may have been a preview tab that a later file replaced (26.4.0881): opened again then.
    if (!(await docTab("README.md").isExisting())) await openFile("README.md");
    await docTab("README.md").click();
    const file = join(E2E_TMP, "config/kodare/settings.json");
    const settings = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...settings, appearance: { theme: "light" } }));
    await browser.waitUntil(
      () =>
        browser.execute(
          () => document.documentElement.dataset.theme === "light",
        ) as Promise<boolean>,
      { timeout: 10_000, timeoutMsg: "the light theme did not arrive" },
    );
    // Mermaid and the terminals redraw after the switch.
    await browser.pause(1_000);
    await shot("appearance-light");
  });
});
