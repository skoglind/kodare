// An interactive fake Claude Code in beta: a script named `claude`, first on the upper terminal's PATH. It stays the
// foreground program (it never `exec`s another one, so Kodare takes it for Claude Code), draws the screens a spec gives it
// and writes every byte that reaches it to a file, as the terminal's canvas cannot be read.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openKodare, showLeftTab, standIn } from "./helpers";
import { AIWS_DIR, E2E_PROJECTS, E2E_TMP } from "./paths";

const [ALPHA, BETA] = [E2E_PROJECTS[0]!, E2E_PROJECTS[1]!];
const B = "[aria-label='beta']";
export const AIWS = join(BETA, AIWS_DIR);
export const WORKLOG = join(AIWS, "worklog/worklog.md");
/** `input`: what reached it; `screen`: what it draws next. */
export const FAKE = join(E2E_TMP, "fake-claude");
const INPUT = join(FAKE, "input");
export const SAVED_ENTRY = "- fake Claude Code: status saved";

/**
 * Asked for its version (not on a terminal) it ends at once; outside beta it only reads. In beta it passes every
 * byte on to `input` as it comes (no echo, no line editing). Its loop draws `screen`, runs Kodare's hook with `event` (its answers go to `said`), and writes the worklog once the save line
 * has arrived.
 */
const fakeClaude = () => `#!/bin/sh
[ -t 0 ] || exit 0
[ "$(pwd -P)" = '${realpathSync(BETA)}' ] || { cat > /dev/null; exit 0; }
d='${FAKE}'
hook=$(sed -n 's/.*"command": "\\(.*\\)".*/\\1/p' "$2" | head -n 1)
stty -icanon -echo
printf '\\033[2J\\033[H Fake Claude Code\\n > '
(
  while :; do
    if [ -f "$d/screen" ]; then cat "$d/screen"; rm -f "$d/screen"; fi
    if [ -f "$d/event" ]; then env -u CLAUDE_PID sh -c "$hook" < "$d/event" >> "$d/said"; rm -f "$d/event"; fi
    if [ ! -f "$d/saved" ] && grep -q 'Kodare is about to close' "$d/input" 2>/dev/null; then
      printf '\\n${SAVED_ENTRY}\\n' >> '${WORKLOG}'
      : > "$d/saved"
    fi
    sleep 0.2
  done
) &
cat >> "$d/input"
`;

/** As Claude Code draws it. */
export const QUESTION =
  "\x1b[2J\x1b[H Do you want to make this edit to notes.txt?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel\n";
export const PROMPT = "\x1b[2J\x1b[H Fake Claude Code\n > ";

export const input = () => (existsSync(INPUT) ? readFileSync(INPUT, "utf8") : "");

/**
 * The fake removes the file once drawn; the pause lets the output reach the terminal's screen, which Kodare reads.
 */
export async function draw(text: string) {
  const file = join(FAKE, "screen");
  writeFileSync(file, text);
  await browser.waitUntil(() => !existsSync(file), {
    timeout: 5_000,
    timeoutMsg: "the fake Claude Code did not draw its screen",
  });
  await browser.pause(1_000);
}

export const claudeWidget = () => $(`${B} section.widget[aria-labelledby$='-claude-title']`);

export async function showWorkspace() {
  await $(`.tab__label[title='${BETA}']`).click();
  await showLeftTab(B, "Widgets");
  await claudeWidget().waitForExist({ timeout: 10_000 });
}

export function event(name: string) {
  const event = { hook_event_name: name, session_id: "s", tool_name: "Bash", tool_use_id: "c" };
  writeFileSync(join(FAKE, "event"), JSON.stringify(event));
  return browser.waitUntil(() => !existsSync(join(FAKE, "event")), { timeout: 5_000 });
}

/** In beta, with alpha open too. */
export async function startFakeClaude() {
  mkdirSync(FAKE, { recursive: true });
  rmSync(INPUT, { force: true });
  standIn("claude", fakeClaude());
  await openKodare(ALPHA, BETA);
  await $(".project[aria-label='beta']:not([hidden])").waitForExist({ timeout: 15_000 });
  await browser.waitUntil(() => existsSync(INPUT), {
    timeout: 15_000,
    timeoutMsg: "the fake Claude Code did not start in beta's upper terminal",
  });
}
