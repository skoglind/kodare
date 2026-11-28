// T-M12-03 — the Changelog widget (AC-M12-05, AC-M12-06).
import { act, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChangelogView, EffectiveSettings } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import { changelogWidget } from "./ChangelogWidget";

const VIEW: ChangelogView = {
  changelog: { root: "project", path: "workspace/changelog/changelog.md" },
  aiws: "workspace",
  git: {
    kind: "commits",
    commits: [
      { hash: "bbb2222", subject: "Add the thing", author: "Ada", time: 1_700_000_000 },
      { hash: "aaa1111", subject: "Fix it", author: "Bo", time: 1_699_000_000 },
    ],
    more: false,
    tag: "v0.3.0",
  },
  gitError: null,
};

async function show(view: ChangelogView) {
  const source = createSource<ChangelogView>({ fetch: async () => view, interval: null });
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "changelog", visible: true }] },
    } as unknown as EffectiveSettings,
  });
  const openFile = vi.fn();
  render(
    <WorkspacePanel
      projectId="p1"
      services={{ widgets: [changelogWidget(() => source)], settings, openFile }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { openFile, section: screen.getByRole("region", { name: /Changelog/ }) };
}

describe("Changelog widget", () => {
  it("lists the verified commits, with no link to the changelog file (AC-M12-05, D-094)", async () => {
    const { section } = await show(VIEW);
    expect(within(section).queryByRole("region", { name: "Authored" })).toBeNull();
    expect(within(section).queryByRole("button", { name: /changelog\.md/ })).toBeNull();
    const verified = within(section).getByRole("region", { name: "Verified – Git" });
    expect(verified).toHaveTextContent("2 commits since v0.3.0");
    expect(within(verified).getAllByRole("listitem")).toHaveLength(2);
    expect(verified).toHaveTextContent("bbb2222");
    expect(verified).toHaveTextContent("Add the thing — Ada");
  });

  it("without a tag lists the commits and says so; more than the cap is marked", async () => {
    const { section } = await show({
      ...VIEW,
      git: {
        kind: "commits",
        commits: VIEW.git!.kind === "commits" ? VIEW.git!.commits : [],
        more: true,
        tag: null,
      },
    });
    expect(section).toHaveTextContent("No tag yet: the last 2 commits");
  });

  it("without a changelog still lists the commits (AC-M12-06)", async () => {
    const { section } = await show({ ...VIEW, changelog: null, aiws: "ai" });
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
  });

  it("names Git's state when there are no commits to list", async () => {
    const { section } = await show({ ...VIEW, git: { kind: "notRepository" } });
    expect(section).toHaveTextContent("This folder is not in a Git repository.");
  });
});

describe("Changelog widget text from Git (F-M12-S-06)", () => {
  it("shows hidden characters in Git's error line as U+FFFD", async () => {
    const { section } = await show({ ...VIEW, git: null, gitError: "bad‮ref" });
    expect(section).toHaveTextContent("Git: bad�ref");
  });
});
