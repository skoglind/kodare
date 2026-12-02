// T-UX-02 / TASK-000088 (D-195, DEC-000039): the Files tab's "Worktrees" list. A repository with a worktree beside the
// project folder (outside it) and one inside it (`.claude/worktrees/…`, as Claude Code's agents make them): the list
// names all three — this project first — with what is checked out, where each is and only the markers that stand out;
// a long branch no longer hides the folder's name; the inside one's folder carries its branch in the tree and is shown
// there from the menu; a click opens a worktree as a project tab; the list follows `git worktree add` / `remove` (the
// watcher on `.git/worktrees`).
//
// The app is restarted with beta (a known folder) and epsilon, a new repository next to the specs' projects.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openContextMenu } from "../helpers";
import { E2E_APPLICATION, E2E_PROJECTS, E2E_TMP } from "../paths";

const EPSILON = join(E2E_TMP, "projects", "epsilon");
const BESIDE = join(E2E_TMP, "projects", "epsilon-beside");
const LATER = join(E2E_TMP, "projects", "epsilon-later");
const INNER = ".claude/worktrees/agent-a85af41e9737ee5a8";
const INNER_BRANCH = "worktree-agent-a85af41e9737ee5a8";
const E = "[aria-label='epsilon']";
const GROUP = `${E} section.worktrees-node`;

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
      "-c",
      "commit.gpgSign=false",
      ...args,
    ],
    {
      cwd: EPSILON,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    },
  );
  if (res.status !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
}

/** The list's row of the worktree folder `name` (its accessible name starts with the folder's name). */
const row = (name: string) => $(GROUP).$(`button.worktrees-node__row[aria-label^='${name}, ']`);

describe("T-UX-02 / TASK-000088: the Worktrees list in the Files tab", () => {
  before(async () => {
    mkdirSync(EPSILON, { recursive: true });
    writeFileSync(join(EPSILON, "README.md"), "# Epsilon\n");
    git("init", "-q");
    git("add", "README.md");
    git("commit", "-q", "-m", "First");
    git("worktree", "add", "-q", "--detach", BESIDE);
    git("worktree", "add", "-q", "-b", INNER_BRANCH, INNER);
    git("worktree", "lock", "--reason", "e2e", INNER);
    await browser.reloadSession({
      "tauri:options": { application: E2E_APPLICATION, args: [E2E_PROJECTS[1]!, EPSILON] },
    } as WebdriverIO.Capabilities);
    await $(`.project${E}:not([hidden])`).waitForExist({ timeout: 15_000 });
    await $(E).$("button=Files").click();
  });

  it("lists the repository's worktrees, this project first, with what is checked out and where", async () => {
    await $(GROUP).waitForDisplayed({ timeout: 10_000 });
    await expect($(GROUP)).toHaveText(expect.stringMatching(/worktrees/i));
    // The text inside a labelled button is not WebDriver's visible text: read it as content.
    const names = await $(GROUP)
      .$$(".worktrees-node__name")
      .map((n) => n.getProperty("textContent"));
    expect(names).toEqual(["epsilon", "epsilon-beside", "agent-a85af41e9737ee5a8"]);
    await expect(row("epsilon")).toHaveAttribute(
      "aria-label",
      "epsilon, branch main, this project, main worktree",
    );
    await expect(row("epsilon-beside")).toHaveAttribute(
      "aria-label",
      expect.stringMatching(/^epsilon-beside, detached at [0-9a-f]{7}, at \.\.\/epsilon-beside$/),
    );
    await expect(row("agent-a85af41e9737ee5a8")).toHaveAttribute(
      "aria-label",
      `agent-a85af41e9737ee5a8, branch ${INNER_BRANCH}, locked: e2e, at ${INNER}`,
    );
    // No "linked" on every row; the name is not squeezed out by a long branch (it was, TASK-000088).
    await expect($(GROUP).$(".explorer__badge=linked")).not.toBeExisting();
    const name = row("agent-a85af41e9737ee5a8").$(".worktrees-node__name");
    expect((await name.getSize()).width).toBeGreaterThan(40);
  });

  it("a worktree folder inside the project carries its branch in the tree and is shown there from the menu", async () => {
    await openContextMenu(row("agent-a85af41e9737ee5a8"));
    await $("[role='menu']").$("[role='menuitem']=Show in Files").click();
    const folder = $(`${E} [role='tree'][aria-label='Files'] [data-path='${INNER}']`);
    await folder.waitForExist({ timeout: 5_000 });
    await expect(folder).toHaveAttribute(
      "aria-label",
      expect.stringContaining(`Git worktree, branch ${INNER_BRANCH}`),
    );
    await expect(folder.$(".explorer__badge=locked")).toBeExisting();
    // The folder's name keeps its room beside the long branch badge.
    expect((await folder.$(".explorer__name").getSize()).width).toBeGreaterThan(40);
  });

  it("follows git worktree add and remove", async () => {
    git("worktree", "add", "-q", "-b", "later", LATER);
    await row("epsilon-later").waitForExist({ timeout: 5_000 });
    git("worktree", "remove", "--force", LATER);
    await row("epsilon-later").waitForExist({ timeout: 5_000, reverse: true });
  });

  it("a click opens a worktree as a project tab", async () => {
    await row("epsilon-beside").click();
    await $(`.project[aria-label='epsilon-beside']:not([hidden])`).waitForExist({
      timeout: 15_000,
    });
  });
});
