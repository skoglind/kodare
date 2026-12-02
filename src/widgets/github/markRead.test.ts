// T-INV-39 — what "Mark all as read" asks for and what a mark hides.
import { describe, expect, it } from "vitest";
import type { GithubInbox, PrItem } from "../../ipc/types";
import { readKey, repoReads, threadsOf, withoutRead } from "./markRead";

const item = (over: Partial<PrItem>): PrItem => ({
  repo: "octo/hello",
  number: 1,
  title: "t",
  url: "",
  author: "a",
  draft: false,
  updatedAt: "2026-11-01T00:00:00Z",
  pullRequest: true,
  unread: false,
  unreadThreads: [],
  ...over,
});

const inbox: GithubInbox = {
  kind: "items",
  repos: ["octo/hello", "me/app"],
  reviewRequests: [
    item({ unread: true, unreadThreads: [{ threadId: "1", updatedAt: "2026-11-29T10:00:00Z" }] }),
  ],
  totalReviewRequests: 1,
  mentions: [],
  totalMentions: 0,
  mine: [],
  totalMine: 0,
  notifications: [
    {
      threadId: "2",
      repo: "OCTO/hello",
      title: "n",
      subjectType: "Issue",
      reason: "mention",
      updatedAt: "2026-11-30T10:00:00Z",
      prNumber: null,
      url: null,
    },
    {
      threadId: "3",
      repo: "other/elsewhere",
      title: "not ours",
      subjectType: "Issue",
      reason: "mention",
      updatedAt: "2026-11-30T11:00:00Z",
      prNumber: null,
      url: null,
    },
    {
      threadId: "4",
      repo: "me/app",
      title: "odd time",
      subjectType: "Issue",
      reason: "mention",
      updatedAt: "yesterday",
      prNumber: null,
      url: null,
    },
  ],
  moreNotifications: false,
};

describe("markRead", () => {
  it("asks only the project's repositories, each up to its newest notification in GitHub's time form", () => {
    expect(repoReads(inbox)).toEqual([{ repo: "octo/hello", lastReadAt: "2026-11-30T10:00:00Z" }]);
    expect(repoReads({ kind: "noRepository" })).toEqual([]);
  });

  it("lists every unread thread with its repository", () => {
    expect(threadsOf(inbox).map((t) => `${t.repo}:${t.threadId}`)).toEqual([
      "OCTO/hello:2",
      "other/elsewhere:3",
      "me/app:4",
      "octo/hello:1",
    ]);
  });

  it("hides the marked threads; nothing marked is the same object", () => {
    expect(withoutRead(inbox, new Set())).toBe(inbox);
    expect(withoutRead(inbox, new Set(["9@x"]))).toBe(inbox);
    const next = withoutRead(
      inbox,
      new Set([
        readKey({ threadId: "1", updatedAt: "2026-11-29T10:00:00Z" }),
        readKey({ threadId: "2", updatedAt: "2026-11-30T10:00:00Z" }),
      ]),
    );
    if (next.kind !== "items") throw new Error(next.kind);
    expect(next.notifications.map((n) => n.threadId)).toEqual(["3", "4"]);
    expect(next.reviewRequests[0]).toMatchObject({ unread: false, unreadThreads: [] });
    // The same thread with a newer update is another notification.
    expect(withoutRead(inbox, new Set(["2@2026-11-01T00:00:00Z"]))).toBe(inbox);
  });
});
