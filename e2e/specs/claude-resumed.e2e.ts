// A fake `claude` that stays the terminal's foreground program, writes down how it was started and runs Kodare's hook
// with the events the spec gives it.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { closeApp, openKodare, standIn } from "../helpers";
import { E2E_PROJECTS, E2E_TMP } from "../paths";

const [ALPHA, BETA] = [E2E_PROJECTS[0]!, E2E_PROJECTS[1]!];
const FAKE = join(E2E_TMP, "fake-killed");
const SESSION = "4a61ca38-b6e2-46cd-b37e-eb87e660de41";
const TRANSCRIPT = join(FAKE, `${SESSION}.jsonl`);

/** It reads with the shell's own `read`: a child would live on after the kill and hold the terminal. */
const fakeClaude = () => `#!/bin/sh
d='${FAKE}'
[ -t 0 ] || exit 0
[ "$(pwd -P)" = '${realpathSync(BETA)}' ] || exit 0
hook=$(sed -n 's/.*"command": "\\(.*\\)".*/\\1/p' "$2" | head -n 1)
printf '%s\\n' "$*" > "$d/args"
echo $$ > "$d/pid"
(
  while kill -0 $$ 2>/dev/null; do
    if [ -f "$d/event" ]; then CLAUDE_PID=$$ sh -c "$hook" < "$d/event" >> "$d/said"; rm -f "$d/event"; fi
    sleep 0.1
  done
) &
while read -r _; do :; done
`;

const file = (name: string) => join(FAKE, name);
const read = (name: string) => (existsSync(file(name)) ? readFileSync(file(name), "utf8") : "");

async function event(name: string, more: object = {}) {
  const of = { hook_event_name: name, session_id: SESSION, transcript_path: TRANSCRIPT, cwd: BETA };
  writeFileSync(file("event.part"), JSON.stringify({ ...of, ...more }));
  renameSync(file("event.part"), file("event"));
  await browser.waitUntil(() => !existsSync(file("event")), { timeout: 5_000 });
}

const started = () =>
  browser.waitUntil(() => existsSync(file("pid")), {
    timeout: 15_000,
    timeoutMsg: "the fake Claude Code did not start",
  });

const bar = () => $("[aria-label='beta'] [aria-label='Interrupted session']");

/** Kodare looks at what runs once a second; before that look the restart would not ask. */
const seenRunning = () => browser.pause(2_000);
async function restartAnyway() {
  const question = $("[role='alertdialog']");
  await question.waitForDisplayed({ timeout: 5_000 });
  await question.$("button=Restart").click();
}

async function killInATurn() {
  await event("UserPromptSubmit", { prompt: "work" });
  await event("SubagentStart", { agent_id: "a629", agent_type: "Explore" });
  const pid = Number(read("pid"));
  for (const name of ["pid", "args", "said"]) rmSync(file(name), { force: true });
  process.kill(pid, "SIGKILL");
  await bar().waitForDisplayed({ timeout: 10_000 });
}

describe("A Claude Code that was killed, or closed with Kodare", () => {
  before(async () => {
    mkdirSync(FAKE, { recursive: true });
    writeFileSync(TRANSCRIPT, "{}\n");
    standIn("claude", fakeClaude());
    // Another spec may have trusted it.
    rmSync(join(E2E_TMP, "config/kodare/project-trust.json"), { force: true });
    await openKodare(ALPHA, BETA);
    await $(".project[aria-label='beta']:not([hidden])").waitForExist({ timeout: 15_000 });
    await started();
  });

  after(() => {
    standIn("claude");
  });

  it("offers to go on, and Go on resumes that session", async () => {
    await killInATurn();
    await expect(bar()).toHaveText(expect.stringContaining("in the middle of its work"));
    await bar().$("button=Continue").click();
    await started();
    expect(read("args")).toContain(`--resume ${SESSION}`);
    expect(read("args")).not.toContain("Kodare:");
    await event("SessionStart", { source: "resume" });
    expect(read("said")).toBe("");
    await bar().waitForExist({ reverse: true, timeout: 5_000 });
  });

  it("one that was closed with Kodare goes on in the same session, until the shell is restarted", async () => {
    const open = async () => {
      await openKodare(BETA);
      await started();
    };
    const close = async () => {
      for (const name of ["pid", "args", "said"]) rmSync(file(name), { force: true });
      await closeApp();
    };
    await close();
    await open();
    await event("SessionStart", { source: "startup" });
    await event("UserPromptSubmit", { prompt: "work" });
    await event("Stop", { background_tasks: [] });
    // The second time nothing was asked of it in between.
    for (let i = 0; i < 2; i++) {
      await close();
      await open();
      expect(read("args")).toContain(`--resume ${SESSION}`);
      expect(read("args")).not.toContain("Kodare:");
      await event("SessionStart", { source: "resume" });
      expect(read("said")).toBe("");
      await expect(bar()).not.toExist();
    }

    await seenRunning();
    for (const name of ["pid", "args"]) rmSync(file(name), { force: true });
    await browser.execute(() =>
      document
        .querySelector("[aria-label='beta'] [data-terminal-role='claude'] .terminal__xterm")!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 80, clientY: 200 })),
    );
    await $("[role='menu']").$("button*=Restart shell").click();
    await restartAnyway();
    await started();
    expect(read("args")).not.toContain("--resume");
  });
});
