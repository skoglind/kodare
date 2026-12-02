// T-M9-04 — the Git widget with fixture data (AC-M9-13, REQ-GIT-02, -05); T-INV-35 (WA-08..WA-13) — the branch line
// in words, the last commit on top, the grouped list, its height limit, the row menu, double click and copy.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangedPath, EffectiveSettings, GitStatus, RepoStatus } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import { gitWidget, type GitServices } from "./GitWidget";
import { LIMIT } from "./ChangeList";
import { clearSelection, mouseClick, selectText } from "../../test/selection";

const REPO: RepoStatus = {
  branch: "main",
  head: "abc1234",
  upstream: "origin/main",
  ahead: 2,
  behind: 1,
  staged: 1,
  unstaged: 2,
  untracked: 1,
  conflicted: 0,
  paths: [
    { display: "src/a.ts", path: "src/a.ts", state: "staged", code: "M.", from: null },
    { display: "old.txt", path: "old.txt", state: "unstaged", code: ".D", from: null },
    { display: "../outside.md", path: null, state: "unstaged", code: ".M", from: null },
    { display: "new/", path: "new/", state: "untracked", code: "??", from: null },
  ],
  more: 3,
  lastCommit: { hash: "abc1234", subject: "Fix the thing", author: "Ada", time: 0 },
  operation: "rebase",
  unpushed: [],
  stashes: [],
  moreStashes: false,
  slow: false,
  untrackedSkipped: false,
};

interface ShowOptions {
  views?: boolean;
  diff?: boolean;
  services?: GitServices;
}

async function show(status: GitStatus, options: ShowOptions | boolean = {}) {
  const o: ShowOptions = typeof options === "boolean" ? { views: options } : options;
  const source = createSource<GitStatus>({ fetch: async () => status, interval: null });
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "git", visible: true }] },
    } as unknown as EffectiveSettings,
  });
  const openFile = vi.fn();
  const openView = vi.fn();
  const openDiff = vi.fn();
  render(
    <WorkspacePanel
      projectId="p1"
      services={{
        widgets: [gitWidget(() => source, o.services)],
        settings,
        openFile,
        ...(o.views ? { openView } : {}),
        ...(o.diff ? { openDiff } : {}),
      }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { openFile, openView, openDiff, section: screen.getByRole("region", { name: /Git/ }) };
}

const file = (display: string, state: ChangedPath["state"], code: string): ChangedPath => ({
  display,
  path: display,
  state,
  code,
  from: null,
});

afterEach(() => vi.useRealTimers());

describe("Git widget", () => {
  it("shows branch, its upstream in words, the operation, the groups, paths and the last commit (AC-M9-13)", async () => {
    const { openFile, section } = await show({ kind: "repository", ...REPO });
    const branch = section.querySelector(".git__branch")!;
    expect(branch).toHaveTextContent("main↑2 to push · ↓1 to pull");
    // The arrows are decoration (WA-12).
    for (const arrow of branch.querySelectorAll(".git__upstream [aria-hidden='true']"))
      expect(["↑", "↓"]).toContain(arrow.textContent);
    expect(within(section).getByRole("status")).toHaveTextContent("Rebase in progress");
    // The header counts every uncommitted entry, the listed and the rest.
    expect(screen.getByRole("button", { name: /^Git/, expanded: true })).toHaveTextContent("Git7");
    // Groups with their counts (WA-10, D-196), in the order conflicted, staged, changes, untracked.
    const groups = within(section).getAllByRole("list", { name: /^(Staged|Changes|Untracked)/ });
    expect(groups.map((g) => g.getAttribute("aria-labelledby"))).toHaveLength(3);
    expect(within(section).getByRole("list", { name: "Staged 1" })).toBeInTheDocument();
    expect(within(section).getByRole("list", { name: "Changes 2" })).toBeInTheDocument();
    expect(within(section).getByRole("list", { name: "Untracked 1" })).toBeInTheDocument();
    const staged = within(section).getByRole("list", { name: "Staged 1" });
    // No openDiff: a click opens the file itself.
    mouseClick(within(staged).getByRole("button", { name: "src/a.ts, modified" }));
    expect(openFile).toHaveBeenCalledWith("p1", "src/a.ts");
    // Deleted without views, outside the project: shown, inert.
    for (const name of ["old.txt, deleted", "../outside.md, modified"])
      expect(within(section).getByRole("button", { name })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    expect(section).toHaveTextContent("3 more not listed");
    expect(within(section).getByRole("list", { name: "Last commit" })).toHaveTextContent(
      "abc1234Fix the thingAda",
    );
  });

  it("the last commit comes right under the branch line, before the changes (WA-11)", async () => {
    const { section } = await show({ kind: "repository", ...REPO });
    const last = within(section).getByRole("list", { name: "Last commit" });
    const changes = within(section).getByRole("list", { name: "Staged 1" });
    expect(section.querySelector(".git__branch")!.nextElementSibling).toContainElement(last);
    expect(last.compareDocumentPosition(changes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a row shows the file name first and its folder after it; a letter with its meaning (WA-09, WA-10)", async () => {
    const { section } = await show({
      kind: "repository",
      ...REPO,
      paths: [
        file("src/ui/documents/markdown/MarkdownPreview.tsx", "unstaged", ".M"),
        { ...file("lib/new.ts", "staged", "R."), from: "old.ts" },
        file("both.ts", "both", "MM"),
        file("x.ts", "conflicted", "UU"),
      ],
      staged: 2,
      unstaged: 2,
      untracked: 0,
      conflicted: 1,
      more: 0,
    });
    const row = within(section).getByRole("button", {
      name: "src/ui/documents/markdown/MarkdownPreview.tsx, modified",
    });
    expect(row.querySelector(".git__file")).toHaveTextContent("MarkdownPreview.tsx");
    expect(row.querySelector(".git__dir")).toHaveTextContent("src/ui/documents/markdown");
    expect(row.closest("li")!.querySelector(".git__letter")).toHaveTextContent("M");
    expect(row.closest("li")!.querySelector(".git__letter")).toHaveAttribute("aria-hidden", "true");
    // A move: one row, its origin named.
    const moved = within(section).getByRole("button", { name: "lib/new.ts, renamed from old.ts" });
    expect(moved).toHaveTextContent("new.tslib · from old.ts");
    expect(moved.title).toContain("old.ts → lib/new.ts");
    // Staged and changed again: in both groups.
    expect(within(section).getAllByRole("button", { name: "both.ts, modified" })).toHaveLength(2);
    // Conflicts come first.
    const titles = [...section.querySelectorAll(".git__group-title")].map((t) => t.textContent);
    expect(titles).toEqual(["Conflicted 1", "Staged 2", "Changes 2"]);
    expect(
      within(section).getByRole("button", { name: "x.ts, conflicted: both modified" }),
    ).toBeInTheDocument();
  });

  it("a click opens the diff as a preview; a double click or Enter keeps the tab (WA-13)", async () => {
    const { openDiff, openFile, section } = await show(
      { kind: "repository", ...REPO },
      { diff: true },
    );
    const row = within(section).getByRole("button", { name: "src/a.ts, modified" });
    mouseClick(row);
    expect(openDiff).toHaveBeenLastCalledWith("p1", "src/a.ts", undefined);
    fireEvent.doubleClick(row);
    expect(openDiff).toHaveBeenLastCalledWith("p1", "src/a.ts", { keep: true });
    openDiff.mockClear();
    // Enter (a click with detail 0) keeps it, as in the Explorer.
    fireEvent.click(row);
    expect(openDiff).toHaveBeenLastCalledWith("p1", "src/a.ts", { keep: true });
    expect(openFile).not.toHaveBeenCalled();
  });

  it("a deleted file opens its change as a view; a staged move opens the new path (T-INV-33, WA-04)", async () => {
    const { openFile, openView, section } = await show(
      {
        kind: "repository",
        ...REPO,
        paths: [...REPO.paths, { ...file("lib/new.ts", "staged", "R."), from: "old.ts" }],
      },
      true,
    );
    mouseClick(within(section).getByRole("button", { name: "old.txt, deleted" }));
    expect(openView).toHaveBeenCalledWith("p1", "gitdiff:old.txt");
    expect(openFile).not.toHaveBeenCalled();
    mouseClick(within(section).getByRole("button", { name: "lib/new.ts, renamed from old.ts" }));
    expect(openFile).toHaveBeenCalledWith("p1", "lib/new.ts");
    // Outside the project: still inert; a folder is inert without the Explorer service.
    for (const name of ["../outside.md, modified", "new/, untracked"])
      expect(within(section).getByRole("button", { name })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
  });

  it("shows the first rows only, with Show all / Show fewer (WA-11)", async () => {
    const paths = Array.from({ length: LIMIT + 5 }, (_, i) => file(`f${i}.ts`, "unstaged", ".M"));
    const { section } = await show({
      kind: "repository",
      ...REPO,
      paths,
      staged: 0,
      unstaged: paths.length,
      untracked: 0,
      more: 0,
    });
    const list = within(section).getByRole("list", { name: `Changes ${LIMIT + 5}` });
    expect(within(list).getAllByRole("button")).toHaveLength(LIMIT);
    const all = within(section).getByRole("button", { name: `Show all ${LIMIT + 5}` });
    expect(all).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(all);
    expect(within(list).getAllByRole("button")).toHaveLength(LIMIT + 5);
    // The same button, so the focus stays on it.
    expect(all).toHaveTextContent("Show fewer");
    expect(all).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(all);
    expect(within(list).getAllByRole("button")).toHaveLength(LIMIT);
  });

  it("the rows are one tab stop; arrows, Home and End move between them across groups", async () => {
    const { section } = await show({ kind: "repository", ...REPO });
    const rows = [...section.querySelectorAll<HTMLButtonElement>(".git__open")];
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
    rows[0]!.focus();
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1]!, { key: "End" });
    expect(document.activeElement).toBe(rows[3]);
    expect(rows.map((r) => r.tabIndex)).toEqual([-1, -1, -1, 0]);
    fireEvent.keyDown(rows[3]!, { key: "Home" });
    expect(document.activeElement).toBe(rows[0]);
  });

  it("the row menu: show changes, open, history, Explorer, copy paths; Shift+F10 opens it and the focus comes back (WA-13)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const copy = vi.fn(async (_text: string) => undefined);
    const notify = vi.fn();
    const services: GitServices = {
      copy,
      notify,
      openFile: vi.fn(),
      reveal: vi.fn(),
      rootOf: () => "/home/u/proj",
    };
    const { openDiff, openView, section } = await show(
      { kind: "repository", ...REPO },
      { views: true, diff: true, services },
    );
    const row = within(section).getByRole("button", { name: "src/a.ts, modified" });
    row.focus();
    fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    let menu = screen.getByRole("menu", { name: "Actions for src/a.ts" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual([
      "Show changes",
      "Open file",
      "Show history",
      "Show in Explorer",
      "Copy path",
      "Copy relative path",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Show changes" }));
    expect(openDiff).toHaveBeenLastCalledWith("p1", "src/a.ts", undefined);
    // Back on the row it was opened from (T-UX-01).
    await act(async () => vi.runAllTimers());
    expect(document.activeElement).toBe(row);

    const choose = async (label: string) => {
      fireEvent.contextMenu(row.closest("li")!, { clientX: 10, clientY: 10 });
      menu = screen.getByRole("menu");
      await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: label })));
    };
    await choose("Open file");
    expect(services.openFile).toHaveBeenCalledWith("p1", "src/a.ts");
    await choose("Show history");
    expect(openView).toHaveBeenLastCalledWith("p1", "githistory:src/a.ts");
    await choose("Show in Explorer");
    expect(services.reveal).toHaveBeenCalledWith("p1", "src/a.ts");
    await choose("Copy path");
    expect(copy).toHaveBeenLastCalledWith("/home/u/proj/src/a.ts");
    expect(notify).toHaveBeenLastCalledWith("Copied the path.", "info");
    await choose("Copy relative path");
    expect(copy).toHaveBeenLastCalledWith("src/a.ts");

    // A deleted file: no file to open or show; outside the project: its repository path only.
    fireEvent.contextMenu(
      within(section).getByRole("button", { name: "old.txt, deleted" }).closest("li")!,
    );
    expect(
      within(screen.getByRole("menu"))
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual(["Show changes", "Show history", "Copy path", "Copy relative path"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.contextMenu(
      within(section).getByRole("button", { name: "../outside.md, modified" }).closest("li")!,
    );
    expect(
      within(screen.getByRole("menu"))
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual(["Copy path in the repository"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    // An untracked folder: a click shows it in the Explorer.
    mouseClick(within(section).getByRole("button", { name: "new/, untracked" }));
    expect(services.reveal).toHaveBeenLastCalledWith("p1", "new");
  });

  it("a failed copy says so as an error", async () => {
    const notify = vi.fn();
    const { section } = await show(
      { kind: "repository", ...REPO },
      { services: { copy: () => Promise.reject(new Error("no clipboard")), notify } },
    );
    fireEvent.contextMenu(
      within(section).getByRole("button", { name: "src/a.ts, modified" }).closest("li")!,
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Copy relative path" })),
    );
    expect(notify).toHaveBeenCalledWith("Could not copy the relative path: no clipboard", "error");
  });

  it("the upstream in words: in sync, to push only, no upstream, gone; nothing when detached (WA-12)", async () => {
    const line = async (r: Partial<RepoStatus>) => {
      const { section } = await show({ kind: "repository", ...REPO, ...r });
      const text = section.querySelector(".git__branch")!.textContent;
      document.body.innerHTML = "";
      return text;
    };
    expect(await line({ ahead: 0, behind: 0 })).toBe("mainin sync with origin/main");
    expect(await line({ ahead: 3, behind: 0 })).toBe("main↑3 to push");
    expect(await line({ upstream: null, ahead: null, behind: null })).toBe(
      "mainnot pushed (no upstream)",
    );
    expect(await line({ ahead: null, behind: null })).toBe("mainorigin/main is gone");
    expect(await line({ branch: null, upstream: null })).toBe("detached at abc1234");
  });

  it("lists the unpushed commits and the stashes on request; each and the last commit open the commit (T-INV-36)", async () => {
    const { openView, section } = await show(
      {
        kind: "repository",
        ...REPO,
        ahead: 3,
        unpushed: [
          { hash: "ccc3333", subject: "Mine 2", author: "Ada", time: 0 },
          { hash: "bbb2222", subject: "Mine 1", author: "Ada", time: 0 },
        ],
        stashes: [
          { hash: "ddd4444", subject: "WIP on main: abc1234 Fix", author: "Ada", time: 0 },
          { hash: "eee5555", subject: "On main: try", author: "Ada", time: 0 },
        ],
        moreStashes: false,
      },
      true,
    );
    const unpushed = within(section).getByRole("button", { name: "3 commits not pushed" });
    expect(unpushed).toHaveAttribute("aria-expanded", "false");
    expect(within(section).queryByRole("list", { name: "Commits not pushed" })).toBeNull();
    fireEvent.click(unpushed);
    expect(unpushed).toHaveAttribute("aria-expanded", "true");
    const list = within(section).getByRole("list", { name: "Commits not pushed" });
    expect(list).toHaveTextContent("ccc3333Mine 2");
    // Only two of the three are listed (the bound): the rest is named.
    expect(section).toHaveTextContent("and 1 more");
    fireEvent.click(within(list).getAllByRole("button")[1]!);
    expect(openView).toHaveBeenLastCalledWith("p1", "commit:bbb2222");

    fireEvent.click(within(section).getByRole("button", { name: "2 stashes" }));
    const stashes = within(section).getByRole("list", { name: "Stashes" });
    const [first, second] = within(stashes).getAllByRole("button");
    expect(first).toHaveTextContent("stash@{0}WIP on main: abc1234 Fix");
    expect(second).toHaveTextContent("stash@{1}On main: try");
    fireEvent.click(second!);
    expect(openView).toHaveBeenLastCalledWith("p1", "commit:eee5555");

    const last = within(section).getByRole("list", { name: "Last commit" });
    fireEvent.click(within(last).getByRole("button"));
    expect(openView).toHaveBeenLastCalledWith("p1", "commit:abc1234");
  });

  it("no unpushed list without an upstream or while nothing is ahead; one stash in words", async () => {
    const { section } = await show({
      kind: "repository",
      ...REPO,
      ahead: 0,
      stashes: [{ hash: "ddd4444", subject: "On main: x", author: "A", time: 0 }],
      moreStashes: true,
    });
    expect(within(section).queryByRole("button", { name: /not pushed/ })).toBeNull();
    expect(within(section).getByRole("button", { name: "1+ stashes" })).toBeInTheDocument();
  });

  it("a detached HEAD, a clean tree, no commits yet", async () => {
    const { section } = await show({
      kind: "repository",
      ...REPO,
      branch: null,
      upstream: null,
      staged: 0,
      unstaged: 0,
      untracked: 0,
      paths: [],
      more: 0,
      lastCommit: null,
      operation: null,
    });
    expect(section).toHaveTextContent("detached at abc1234");
    expect(section).toHaveTextContent("Clean");
    expect(within(section).queryByRole("list")).toBeNull();
    expect(section).not.toHaveTextContent("Git is slow here");
    expect(screen.getByRole("button", { name: /^Git/, expanded: true })).toHaveTextContent(
      /^.Git$/,
    );
  });

  it("a slow repository says so, and why untracked files are not counted (T-INV-71, STAB-12)", async () => {
    const slow = await show({ kind: "repository", ...REPO, slow: true });
    expect(within(slow.section).getByRole("note")).toHaveTextContent(
      "Git is slow here, so the status refreshes less often.",
    );
    expect(slow.section).not.toHaveTextContent("Untracked files are not counted");
    cleanup();
    const skipped = await show({ kind: "repository", ...REPO, slow: true, untrackedSkipped: true });
    expect(within(skipped.section).getByRole("note")).toHaveTextContent(
      "Untracked files are not counted: listing them took over 30 s in this repository.",
    );
  });

  it("not a repository and git missing are states, not errors (REQ-GIT-02)", async () => {
    const { section } = await show({ kind: "notRepository" });
    expect(section).toHaveTextContent("This folder is not in a Git repository.");
    expect(within(section).queryByRole("alert")).toBeNull();
  });

  it("git missing", async () => {
    const { section } = await show({ kind: "gitMissing" });
    expect(section).toHaveTextContent("Git was not found on PATH. Install Git to see the status.");
  });
});

describe("selectable text (T-INV-13, WA-35)", () => {
  it("the widget body is selectable, its title and Refresh are not", async () => {
    const { section } = await show({ kind: "repository", ...REPO });
    expect(section.querySelector(".widget__body")).toHaveClass("selectable");
    expect(section.querySelector(".widget__header")!.closest(".selectable")).toBeNull();
  });

  it("a drag-selection inside a path row does not open it; a plain click does", async () => {
    const { openFile, section } = await show({ kind: "repository", ...REPO });
    const row = within(section).getByRole("button", { name: "src/a.ts, modified" });
    expect(row).toHaveAttribute("data-selectable-row");
    selectText(row);
    mouseClick(row);
    expect(openFile).not.toHaveBeenCalled();
    clearSelection();
    mouseClick(row);
    expect(openFile).toHaveBeenCalledWith("p1", "src/a.ts");
  });
});

describe("untrusted Git text (F-M9-S-06)", () => {
  it("direction overrides and invisible characters are shown as U+FFFD", async () => {
    const { section } = await show({
      kind: "repository",
      ...REPO,
      branch: "main‮gnp.exe",
      lastCommit: { hash: "abc1234", subject: "ok​hidden", author: "A", time: 0 },
      paths: [file("x‮gnp.ts", "unstaged", ".M")],
    });
    expect(section).toHaveTextContent("main�gnp.exe");
    expect(section).toHaveTextContent("ok�hidden");
    expect(section).toHaveTextContent("x�gnp.ts");
  });
});
