// A page that is loaded again, or whose web process ended, takes the running terminals over. The upper one runs a fake
// `claude` that counts and asks for the background colour, which only a page's terminal answers: so its files say that
// it goes on, and that a page is there again, also when WebDriver has lost the page.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openKodare, standIn, typeKeys, webPids } from "../helpers";
import { E2E_APP_OUTPUT, E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const FAKE = join(E2E_TMP, "fake-reload");
const PANE = ".project[aria-label='beta']:not([hidden]) [data-terminal-role='claude']";

/** `starts`: a line for each start; `answered`: the count at the last answer; `keys`: what was typed. */
const fakeClaude = () => `#!/bin/sh
[ -t 0 ] || exit 0
[ "$(pwd -P)" = '${realpathSync(BETA)}' ] || exit 0
d='${FAKE}'
echo $$ >> "$d/starts"
stty -icanon -echo min 0 time 2
echo first-line-of-the-fake
n=0
while :; do
  n=$((n + 1))
  echo $n > "$d/count"
  if [ -f "$d/say" ]; then cat "$d/say"; rm -f "$d/say"; fi
  printf '\\033]11;?\\033\\\\'
  got=$(dd bs=256 count=1 2>/dev/null)
  case $got in *rgb:*) echo $n > "$d/answered" ;; esac
  case $got in *k*) echo k >> "$d/keys" ;; esac
done
`;

const read = (name: string) =>
  existsSync(join(FAKE, name)) ? readFileSync(join(FAKE, name), "utf8").trim() : "";
const number = (name: string) => Number(read(name) || 0);

const answeredAfter = (count: number, timeout = 20_000) =>
  browser.waitUntil(() => number("answered") > count, {
    timeout,
    timeoutMsg: "no page took the running terminal over",
  });

/** The terminal holds `text` once, as its find bar says: the text itself is drawn on a canvas. */
async function hasOnce(text: string) {
  await $(`${PANE} .terminal__xterm`).click();
  await browser.keys(["Control", "Shift", "f"]);
  const field = $(`${PANE} .terminal-find__field`);
  await field.waitForDisplayed({ timeout: 5_000 });
  await typeKeys(text);
  const status = $(`${PANE} .terminal-find [role='status']`);
  await browser.waitUntil(async () => /(of 1|1 match)$/.test(await status.getText()), {
    timeout: 5_000,
    timeoutMsg: `the terminal does not hold "${text}" once`,
  });
  await browser.keys(["Escape"]);
  await field.waitForExist({ reverse: true, timeout: 5_000 });
}

describe("a page that is loaded again", () => {
  before(async () => {
    mkdirSync(FAKE, { recursive: true });
    standIn("claude", fakeClaude());
    await openKodare(BETA);
    await $(PANE).waitForExist({ timeout: 15_000 });
    await answeredAfter(0);
  });

  after(() => {
    standIn("claude");
  });

  it("shows the same Claude Code with its text, and what is typed reaches it", async () => {
    const before = number("count");
    await browser.refresh();
    await $(`${PANE} .terminal__xterm`).waitForExist({ timeout: 15_000 });
    await answeredAfter(before);
    expect(read("starts").split("\n")).toHaveLength(1);
    writeFileSync(join(FAKE, "say"), "said-after-the-reload\n");
    await browser.waitUntil(() => !existsSync(join(FAKE, "say")), { timeout: 5_000 });
    await browser.pause(500);
    await hasOnce("first-line-of-the-fake");
    await hasOnce("said-after-the-reload");
    await $(`${PANE} .terminal__xterm`).click();
    await browser.keys(["k"]);
    await browser.waitUntil(() => read("keys") !== "", { timeout: 5_000 });
  });

  // Last: WebDriver may not find the page again.
  it("goes on with the same Claude Code when its web process is killed", async () => {
    const web = webPids();
    expect(web.length).toBeGreaterThan(0);
    const before = number("count");
    for (const pid of web) process.kill(pid, "SIGKILL");
    await browser.waitUntil(
      () => readFileSync(E2E_APP_OUTPUT, "utf8").includes("reloading its page"),
      { timeout: 10_000, timeoutMsg: "Kodare did not reload the page" },
    );
    await answeredAfter(before + 1);
    expect(read("starts").split("\n")).toHaveLength(1);
    process.kill(Number(read("starts")), 0);
  });
});
