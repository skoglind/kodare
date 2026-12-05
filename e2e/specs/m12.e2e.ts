// M12 end-to-end coverage: the Activity and Changelog widgets (T-M12-02, T-M12-03; AC-M12-03, -04, -05, -06).
// Beta becomes a Git repository with one commit; the worklog Kodare created on open is opened from Files; a save
// in Documents appears in the stream; the Changelog lists the commit with no tag and hints where a changelog goes.
//
// The app starts with alpha and beta (wdio.conf.ts), on a fresh temporary folder per spec.
import { showLeftTab } from "../helpers";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const WORKLOG = "workspace/worklog/worklog.md";

function git(...args: string[]) {
  const res = spawnSync(
    "git",
    [
      "-c",
      "user.name=E2E",
      "-c",
      "user.email=e2e@example.com",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd: BETA, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } },
  );
  if (res.status !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
}

const widget = (id: string) => $(`${B} section.widget[aria-labelledby$='-${id}-title']`);
/**
 * A commit's row in the Changelog, by its subject (T-INV-44: one line per commit). Found by its DOM text, not by the
 * widget's visible text: WebKitWebDriver's Get Element Text leaves out text in a span with `overflow: hidden` (the
 * row's ellipsized subject and meta), though it is shown.
 */
const commitRow = (subject: string) =>
  widget("changelog").$("ul[aria-label='Commits']").$(`button*=${subject}`);

describe("M12 Activity and Changelog", () => {
  before(async () => {
    writeFileSync(join(BETA, "notes.md"), "# Notes\n");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "First notes");
    await $(`.tab__label[title='${BETA}']`).click();
    await showLeftTab(B, "Activity");
  });

  it("Activity, in a tab of its own, shows the commit from Git; no worklog link (AC-M12-03, F14-04, -15)", async () => {
    const activity = widget("activity");
    await expect(activity).toHaveText(expect.stringContaining("First notes — E2E"), {
      wait: 10_000,
    });
    await expect(activity.$("button=Worklog")).not.toExist();
    // The worklog, opened from Files.
    await $(B).$("button=Files").click();
    const row = (path: string) => $(`${B} [role='tree'][aria-label='Files'] [data-path='${path}']`);
    await row("workspace").click();
    await row("workspace/worklog").waitForExist({ timeout: 5_000 });
    await row("workspace/worklog").click();
    await row(WORKLOG).waitForExist({ timeout: 5_000 });
    await row(WORKLOG).click();
    await expect($(`${B} [role='tab'][data-doc-id='${WORKLOG}']`)).toHaveAttribute(
      "aria-selected",
      "true",
      { wait: 5_000 },
    );
  });

  it("a save in Documents is recorded and appears in the stream (AC-M12-01, -03)", async () => {
    await $(`${B} .documents__modes`).$("button=Edit").click();
    const text = $(`${B} .cm-content[aria-label='Contents of worklog.md']`);
    await text.click();
    await browser.keys(["Control", "End"]);
    for (const ch of "\nE2E line") await browser.keys([ch === "\n" ? "Enter" : ch]);
    await browser.keys(["Control", "s"]);
    await browser.waitUntil(() => readFileSync(join(BETA, WORKLOG), "utf8").includes("E2E line"), {
      timeout: 5_000,
      timeoutMsg: "Ctrl+S did not save",
    });
    const stored = readFileSync(join(BETA, ".kodare/activity.jsonl"), "utf8").trim().split("\n");
    const last = JSON.parse(stored[stored.length - 1]!);
    expect(last).toMatchObject({ version: 1, source: "kodare", kind: "document.saved" });
    expect(last.data.path).toBe(WORKLOG);
    await showLeftTab(B, "Activity");
    await expect(widget("activity")).toHaveText(expect.stringContaining(`Saved ${WORKLOG}`), {
      wait: 5_000,
    });
    // Showing Git alone leaves out Kodare's own events.
    await widget("activity")
      .$("[role='radiogroup'][aria-label='Show']")
      .$("[role='radio']*=Git")
      .click();
    await expect(widget("activity")).not.toHaveText(expect.stringContaining(`Saved ${WORKLOG}`));
    await widget("activity")
      .$("[role='radiogroup'][aria-label='Show']")
      .$("[role='radio']*=All")
      .click();
  });

  it("Changelog lists the commits with no tag (AC-M12-05, -06)", async () => {
    await showLeftTab(B, "Changelog");
    const changelog = widget("changelog");
    await expect(changelog).toHaveText(expect.stringContaining("No tag yet: 1 commit"), {
      wait: 10_000,
    });
    await expect(commitRow("First notes")).toBeDisplayed();
  });

  it("a tag shows the commits since the tag, with no link to the changelog file (AC-M12-05, D-094)", async () => {
    git("tag", "v1");
    mkdirSync(join(BETA, "workspace/changelog"), { recursive: true });
    writeFileSync(join(BETA, "workspace/changelog/changelog.md"), "# Changelog\n");
    git("add", "-A");
    git("commit", "-q", "-m", "Second notes");
    const changelog = widget("changelog");
    await expect(changelog).toHaveText(expect.stringContaining("1 commit since v1"), {
      wait: 5_000,
    });
    await expect(commitRow("Second notes")).toBeDisplayed({ wait: 5_000 });
    await expect(commitRow("First notes")).not.toBeExisting();
    await expect(changelog.$("button=workspace/changelog/changelog.md")).not.toBeExisting();
  });
});
