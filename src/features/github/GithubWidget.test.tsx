import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { GithubInbox, GithubMarkRead, GithubNotification, PrItem } from "../../ipc/types";
import { createSource } from "../../state/sources";
import { panel, settingsShowing } from "../../test/workspacePanel";
import { githubWidget, type GithubWidgetServices } from "./GithubWidget";

async function show(answer: () => GithubInbox, marks: Partial<GithubWidgetServices>) {
  const fetch = vi.fn(async () => answer());
  const source = createSource<GithubInbox>({ fetch, interval: null });
  const notify = vi.fn();
  render(
    panel({
      widgets: [
        githubWidget(() => source, {
          openUrl: vi.fn(),
          notify,
          markRead: vi.fn(),
          markAllRead: vi.fn(),
          ...marks,
        }),
      ],
      settings: settingsShowing("github"),
      openView: vi.fn(),
    }),
  );
  await act(async () => undefined);
  return { notify, fetch, source, section: screen.getByRole("region", { name: /GitHub/ }) };
}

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
  refusedRepos: [],
  ...over,
});

const note = (over: Partial<GithubNotification>): GithubNotification => ({
  threadId: "11",
  repo: "octo/hello",
  title: "v1",
  subjectType: "Release",
  reason: "subscribed",
  updatedAt: "2026-11-29T10:00:00Z",
  prNumber: null,
  url: "https://github.com/octo/hello",
  ...over,
});

const rows = () =>
  within(screen.getByRole("region", { name: "Notifications" })).getAllByRole("listitem");
const press = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

it("a notification marked as read stays gone while GitHub still lists it, until it is newer", async () => {
  const markRead = vi.fn(async (): Promise<GithubMarkRead> => ({ kind: "done" }));
  let answer = inbox({ notifications: [note({}), note({ threadId: "12", title: "v2" })] });
  const { section, source } = await show(() => answer, { markRead });
  await press('Mark "v1" as read');
  expect(markRead).toHaveBeenCalledExactlyOnceWith(["11"]);
  await act(async () => source.trigger());
  expect(section).not.toHaveTextContent("v1");
  answer = inbox({ notifications: [note({ updatedAt: "2026-11-30T08:00:00Z" })] });
  await act(async () => source.trigger());
  expect(rows()[0]).toHaveTextContent("v1");
});

it('"Mark all as read" marks each repository up to the newest that is shown, and leaves out what would be refused', async () => {
  const markAllRead = vi.fn(async (): Promise<GithubMarkRead> => ({ kind: "done" }));
  const review: PrItem = {
    repo: "octo/hello",
    number: 7,
    title: "Fix it",
    url: "https://github.com/octo/hello/pull/7",
    author: "ann",
    draft: false,
    updatedAt: "2026-11-27T10:00:00Z",
    pullRequest: true,
    unread: true,
    unreadThreads: [{ threadId: "21", updatedAt: "2026-11-29T12:00:00Z" }],
  };
  const answer = inbox({
    repos: ["octo/hello", "me/app", "me/odd"],
    reviewRequests: [review],
    notifications: [
      // GitHub's own spelling of it.
      note({ repo: "OCTO/Hello" }),
      note({ threadId: "13", repo: "me/app", updatedAt: "2026-11-28T09:00:00Z" }),
      note({ threadId: "14", repo: "me/odd", title: "odd time", updatedAt: "yesterday" }),
      note({ threadId: "15", repo: "other/elsewhere", title: "not ours" }),
    ],
  });
  await show(() => answer, { markAllRead });
  await press("Mark all as read");
  expect(markAllRead).toHaveBeenCalledExactlyOnceWith("p1", [
    { repo: "octo/hello", lastReadAt: "2026-11-29T12:00:00Z" },
    { repo: "me/app", lastReadAt: "2026-11-28T09:00:00Z" },
  ]);
  const left = rows();
  expect(left).toHaveLength(2);
  expect(left[0]).toHaveTextContent("odd time");
  expect(left[1]).toHaveTextContent("not ours");
});

// Read again only when what GitHub has now is unclear; the mark itself is never sent again.
it.each<[GithubMarkRead, string, number]>([
  [{ kind: "failed", message: "HTTP 404" }, "error", 1],
  [{ kind: "unknown", message: "timed out" }, "warning", 2],
])(
  "a mark that was not made (%o) brings the row back and says so",
  async (result, level, reads) => {
    const markRead = vi.fn(async () => result);
    const answer = inbox({ notifications: [note({})] });
    const { notify, fetch } = await show(() => answer, { markRead });
    await press('Mark "v1" as read');
    expect(rows()[0]).toHaveTextContent("v1");
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.any(String), level);
    expect(fetch).toHaveBeenCalledTimes(reads);
    expect(markRead).toHaveBeenCalledTimes(1);
  },
);
