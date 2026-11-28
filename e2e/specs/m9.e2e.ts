// M9 end-to-end coverage: the Workspace tab and the Git widget (T-M9-04, AC-M9-13). Beta becomes a Git repository
// with one changed file; clicking it in the widget opens it in Documents.
//
// The app starts with alpha and beta (wdio.conf.ts).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";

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

describe("M9 Workspace and Git", () => {
  before(async () => {
    writeFileSync(join(BETA, "notes.md"), "# Notes\n");
    git("init", "-q");
    git("add", "-A"); // with the worklog files Kodare created when beta opened
    git("commit", "-q", "-m", "First notes");
    writeFileSync(join(BETA, "notes.md"), "# Notes\n\nChanged.\n");
    await $(`.tab__label[title='${BETA}']`).click();
  });

  it("the Git widget shows the branch, the change and the last commit; a click opens the file's diff (AC-M9-13, F14-12)", async () => {
    await $(B).$("button=Workspace").click();
    const widget = $(`${B} section.widget[aria-labelledby$='-git-title']`);
    await expect(widget).toHaveText(expect.stringContaining("main"), { wait: 10_000 });
    await expect(widget).toHaveText(expect.stringContaining("1 changed"));
    await expect(widget).toHaveText(expect.stringContaining("First notes"));
    await widget.$("button=notes.md").click();
    await expect($(`${B} [role='tab'][data-doc-id='notes.md']`)).toHaveAttribute(
      "aria-selected",
      "true",
      { wait: 5_000 },
    );
    await expect($(`${B} .documents__modes`).$("button=Diff")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect($(`${B} pre[aria-label='Changes in notes.md']`)).toHaveText(
      expect.stringContaining("+Changed."),
      { wait: 5_000 },
    );
  });

  it("a commit outside Kodare refreshes the widget within a second or two (AC-M9-12)", async () => {
    git("add", "-A"); // the worklog folder may have appeared after the first commit
    git("commit", "-q", "-m", "Second notes");
    const widget = $(`${B} section.widget[aria-labelledby$='-git-title']`);
    await expect(widget).toHaveText(expect.stringContaining("Clean"), { wait: 3_000 });
    await expect(widget).toHaveText(expect.stringContaining("Second notes"));
  });

  it("the statusbar shows beta's branch, clean, from the same source (AC-M9-15)", async () => {
    const bar = $("footer[aria-label='Status bar']");
    await expect(bar).toHaveText(expect.stringContaining("main"), { wait: 5_000 });
    await expect(bar).toHaveText(expect.stringContaining("✓"));
  });

  it("the Settings view hides a widget, saved at once to the project's shared config.json; the global file is untouched; the panel follows (AC-M9-16, AC-M9-20, F14-13, Q2)", async () => {
    const globalFile = join(E2E_TMP, "config/kodare/settings.json");
    const globalBefore = existsSync(globalFile) ? readFileSync(globalFile) : null;
    await $(`${B} [role='tablist'][aria-label='Right panel']`).$("button=Settings").click();
    const view = $(`${B} .settings`);
    await view.waitForDisplayed({ timeout: 5_000 });
    // The widgets are the project's own choices (D-111): Settings opens on the Project tab.
    await expect(view.$("[role='tab'][aria-selected='true']")).toHaveText(
      expect.stringContaining("Project"),
    );
    await view.$("label=Git").$("input").click();
    await expect(view.$(".settings__saved")).toHaveText("Saved.", { wait: 5_000 });
    // The widgets are shareable (Q2, D-147): set nowhere in the project, they go to .kodare/config.json.
    const written = JSON.parse(readFileSync(join(BETA, ".kodare/config.json"), "utf8"));
    expect(written.workspace.widgets[0]).toEqual({ id: "decisions", visible: true });
    expect(written.workspace.widgets.find((w: { id: string }) => w.id === "git").visible).toBe(
      false,
    );
    await expect($(`${B} section.widget[aria-labelledby$='-git-title']`)).not.toBeExisting({
      wait: 5_000,
    });
    // Back on, for the rest of the run.
    await view.$("label=Git").$("input").click();
    await expect($(`${B} section.widget[aria-labelledby$='-git-title']`)).toBeExisting({
      wait: 5_000,
    });
    // Neither write touched the global file (AC-M9-20): byte-identical, or still absent.
    const globalAfter = existsSync(globalFile) ? readFileSync(globalFile) : null;
    expect(globalAfter === null ? null : globalAfter.toString("utf8")).toBe(
      globalBefore === null ? null : globalBefore.toString("utf8"),
    );
  });
});
