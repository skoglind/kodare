// T-CHG-13, T-P10-04 — the GitHub widget (D-098; H9, D-145): the project's own repositories only, four lists (review
// requests and mentions first), "showing N of M", a pull request opens its document, an issue or other notification the
// browser.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EffectiveSettings, GithubInbox, PrItem } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import { createSource, type Source } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import { githubWidget, repoName } from "./GithubWidget";

async function show(
  answer: GithubInbox,
  github: { notifications: boolean; showOwner: boolean } | undefined = undefined,
  /** Each project's own source, as the app gives them (else the one source). */
  pick?: (projectId: string, ours: Source<GithubInbox>) => Source<GithubInbox> | null,
) {
  const source = createSource<GithubInbox>({ fetch: async () => answer, interval: null });
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "github", visible: true }] },
    } as unknown as EffectiveSettings,
  });
  // The project's own settings (D-103); another project's do not apply here.
  const projectSettings = createProjectSettingsStore();
  setProjectSettings(projectSettings, "p2", {
    github: { notifications: false, showOwner: false },
    version: null,
  });
  if (github) setProjectSettings(projectSettings, "p1", { github, version: "v" });
  const openView = vi.fn();
  const openUrl = vi.fn(async () => undefined);
  render(
    <WorkspacePanel
      projectId="p1"
      services={{
        widgets: [
          githubWidget(pick ? (id) => pick(id, source) : source, {
            openUrl,
            notify: vi.fn(),
            projectSettings,
          }),
        ],
        settings,
        openFile: vi.fn(),
        openView,
      }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { openView, openUrl, section: screen.getByRole("region", { name: /GitHub/ }) };
}

const pr = (over: Partial<PrItem>): PrItem => ({
  repo: "octo/hello",
  number: 7,
  title: "Fix it",
  url: "https://github.com/octo/hello/pull/7",
  author: "ann",
  draft: false,
  updatedAt: "2026-11-27T10:00:00Z",
  pullRequest: true,
  ...over,
});

const inbox = (over: Partial<Extract<GithubInbox, { kind: "items" }>>): GithubInbox => ({
  kind: "items",
  repos: ["octo/hello"],
  reviewRequests: [],
  totalReviewRequests: 0,
  mentions: [],
  totalMentions: 0,
  mine: [],
  totalMine: 0,
  notifications: [],
  moreNotifications: false,
  ...over,
});

const headings = (section: HTMLElement) =>
  within(section)
    .getAllByRole("heading")
    .map((h) => h.textContent);

describe("GitHub widget", () => {
  it("without notifications or owners when the settings say so (D-102)", async () => {
    const { section } = await show(
      inbox({
        reviewRequests: [pr({ repo: "acme/kodare", number: 4, title: "Long" })],
        notifications: [
          {
            repo: "octo/hello",
            title: "Bug",
            subjectType: "Issue",
            reason: "mention",
            updatedAt: "t",
            prNumber: null,
            url: "https://github.com/octo/hello/issues/3",
          },
        ],
      }),
      { notifications: false, showOwner: false },
    );
    const requests = within(within(section).getByRole("region", { name: "Review requests" }));
    expect(requests.getByRole("listitem")).toHaveTextContent("kodare#4 Long");
    expect(requests.getByRole("listitem")).not.toHaveTextContent("acme");
    expect(requests.getByRole("button")).toHaveAttribute("title", "Open acme/kodare#4");
    expect(within(section).queryByRole("region", { name: "Notifications" })).toBeNull();
  });

  it("repoName() drops the owner only when asked", () => {
    expect(repoName("octo/hello", true)).toBe("octo/hello");
    expect(repoName("octo/hello", false)).toBe("hello");
    expect(repoName("plain", false)).toBe("plain");
  });

  it("lists review requests, mentions, own pull requests and notifications in that order; a pull request opens its document, an issue the browser", async () => {
    const { section, openView, openUrl } = await show(
      inbox({
        repos: ["octo/hello", "me/app"],
        reviewRequests: [pr({ title: "<b>Review</b> me" })],
        mentions: [
          pr({
            number: 9,
            title: "Crash",
            pullRequest: false,
            url: "https://github.com/octo/hello/issues/9",
          }),
        ],
        mine: [pr({ repo: "me/app", number: 3, title: "Mine", draft: true })],
        notifications: [
          {
            repo: "octo/hello",
            title: "Fix it",
            subjectType: "PullRequest",
            reason: "review_requested",
            updatedAt: "t",
            prNumber: 7,
            url: "https://github.com/octo/hello/pull/7",
          },
          {
            repo: "octo/hello",
            title: "Bug",
            subjectType: "Issue",
            reason: "mention",
            updatedAt: "t",
            prNumber: null,
            url: "https://github.com/octo/hello/issues/3",
          },
        ],
      }),
    );
    expect(section).toHaveTextContent("octo/hello, me/app");
    expect(headings(section)).toEqual([
      "Review requests 1",
      "Mentions 1",
      "Your pull requests 1",
      "Notifications 2",
    ]);
    const requests = within(within(section).getByRole("region", { name: "Review requests" }));
    expect(requests.getByRole("listitem")).toHaveTextContent("octo/hello#7 <b>Review</b> me");
    expect(requests.getByRole("listitem").querySelector("b")).toBeNull();
    fireEvent.click(requests.getByRole("button"));
    expect(openView).toHaveBeenLastCalledWith("p1", "github:octo/hello#7");
    const mentions = within(within(section).getByRole("region", { name: "Mentions" }));
    expect(mentions.getByRole("listitem")).toHaveTextContent("octo/hello#9 Crash · issue");
    fireEvent.click(mentions.getByRole("button"));
    expect(openUrl).toHaveBeenLastCalledWith("https://github.com/octo/hello/issues/9");
    const mine = within(within(section).getByRole("region", { name: "Your pull requests" }));
    expect(mine.getByRole("listitem")).toHaveTextContent("me/app#3 Mine draft");
    const notes = within(within(section).getByRole("region", { name: "Notifications" }));
    const [prNote, issue] = notes.getAllByRole("button");
    expect(issue).toHaveTextContent("· mention");
    fireEvent.click(issue!);
    expect(openUrl).toHaveBeenLastCalledWith("https://github.com/octo/hello/issues/3");
    expect(prNote).toHaveTextContent("· review requested");
    fireEvent.click(prNote!);
    expect(openView).toHaveBeenLastCalledWith("p1", "github:octo/hello#7");
  });

  it('says "showing N of M" when GitHub has more than were fetched (REQ-GH-04)', async () => {
    const { section } = await show(
      inbox({
        reviewRequests: [pr({ number: 1 }), pr({ number: 2 })],
        totalReviewRequests: 120,
        mentions: [pr({ number: 3 })],
        totalMentions: 1,
        notifications: [
          {
            repo: "octo/hello",
            title: "n",
            subjectType: "PullRequest",
            reason: "comment",
            updatedAt: "t",
            prNumber: 4,
            url: null,
          },
        ],
        moreNotifications: true,
      }),
    );
    expect(headings(section)).toEqual([
      "Review requests showing 2 of 120",
      "Mentions 1",
      "Your pull requests 0",
      "Notifications showing the first 1",
    ]);
  });

  it("a project without a GitHub repository shows nothing global (H9)", async () => {
    const { section } = await show({ kind: "noRepository" });
    expect(section).toHaveTextContent("No GitHub repository for this project");
    expect(within(section).queryByRole("list")).toBeNull();
  });

  it("each project reads its own source", async () => {
    const theirs = createSource<GithubInbox>({
      fetch: async () => inbox({ reviewRequests: [pr({ title: "Not ours" })] }),
      interval: null,
    });
    const asked: string[] = [];
    const { section } = await show({ kind: "noRepository" }, undefined, (id, ours) => {
      asked.push(id);
      return id === "p1" ? ours : theirs;
    });
    expect(asked).toContain("p1");
    expect(asked).not.toContain("p2");
    expect(section).not.toHaveTextContent("Not ours");
  });

  it("says how to get gh, or to log in", async () => {
    const { section } = await show({ kind: "ghMissing" });
    expect(section).toHaveTextContent("gh auth login");
    expect(section).toHaveTextContent("not found");
  });

  it("empty lists say so", async () => {
    const { section } = await show(inbox({}));
    expect(section).toHaveTextContent("Nothing waits for your review.");
    expect(section).toHaveTextContent("No open issue or pull request mentions you.");
    expect(section).toHaveTextContent("No unread notifications.");
  });
});
