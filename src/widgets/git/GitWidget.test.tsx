// T-M9-04 — the Git widget with fixture data (AC-M9-13, REQ-GIT-02, -05).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EffectiveSettings, GitStatus, RepoStatus } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import { gitWidget, summary } from "./GitWidget";

const REPO: RepoStatus = {
  branch: "main",
  head: "abc1234",
  upstream: "origin/main",
  ahead: 2,
  behind: 1,
  staged: 1,
  unstaged: 1,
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
};

async function show(status: GitStatus) {
  const source = createSource<GitStatus>({ fetch: async () => status, interval: null });
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "git", visible: true }] },
    } as unknown as EffectiveSettings,
  });
  const openFile = vi.fn();
  render(
    <WorkspacePanel
      projectId="p1"
      services={{ widgets: [gitWidget(() => source)], settings, openFile }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { openFile, section: screen.getByRole("region", { name: /Git/ }) };
}

describe("Git widget", () => {
  it("shows branch, ahead/behind, the operation, counts, paths and the last commit (AC-M9-13)", async () => {
    const { openFile, section } = await show({ kind: "repository", ...REPO });
    expect(section).toHaveTextContent("main ↑2 ↓1");
    expect(within(section).getByRole("status")).toHaveTextContent("Rebase in progress");
    expect(section).toHaveTextContent("1 staged · 1 changed · 1 untracked");
    // The header counts every uncommitted entry, the listed and the rest.
    expect(screen.getByRole("button", { name: /^Git/, expanded: true })).toHaveTextContent("Git7");
    const list = within(section).getByRole("list", { name: "Uncommitted changes" });
    fireEvent.click(within(list).getByRole("button", { name: "src/a.ts" }));
    expect(openFile).toHaveBeenCalledWith("p1", "src/a.ts");
    // Deleted, outside the project, a folder: shown, not openable.
    for (const name of ["old.txt", "../outside.md", "new/"]) {
      expect(within(list).getByText(name).tagName).toBe("SPAN");
    }
    expect(list).toHaveTextContent("and 3 more");
    expect(section).toHaveTextContent("abc1234 Fix the thing — Ada");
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
    expect(screen.getByRole("button", { name: /^Git/, expanded: true })).toHaveTextContent(
      /^.Git$/,
    );
  });

  it("not a repository and git missing are states, not errors (REQ-GIT-02)", async () => {
    const { section } = await show({ kind: "notRepository" });
    expect(section).toHaveTextContent("This folder is not in a Git repository.");
    expect(within(section).queryByRole("alert")).toBeNull();
  });

  it("git missing", async () => {
    const { section } = await show({ kind: "gitMissing" });
    expect(section).toHaveTextContent("Git was not found.");
    expect(summary({ ...REPO, staged: 0, unstaged: 0, untracked: 0, conflicted: 2 })).toBe(
      "2 conflicted",
    );
  });
});

describe("untrusted Git text (F-M9-S-06)", () => {
  it("direction overrides and invisible characters are shown as U+FFFD", async () => {
    const { section } = await show({
      kind: "repository",
      ...REPO,
      branch: "main‮gnp.exe",
      lastCommit: { hash: "abc1234", subject: "ok​hidden", author: "A", time: 0 },
    });
    expect(section).toHaveTextContent("main�gnp.exe");
    expect(section).toHaveTextContent("ok�hidden");
  });
});
