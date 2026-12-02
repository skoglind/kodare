// Marking GitHub notifications as read from the widget (T-INV-39, WA-16, DEC-000014 `gh_mark_read`): a notification
// or an unread item ("Mark as read") or all of them ("Mark all as read"), only on the user's click, one request each
// and never sent again. The rows go at once (optimistic); a failure brings them back and says why in a notice.
//
// A marked notification is known by its thread and its last update (`threadId@updatedAt`): it stays hidden in every
// answer that still has it (a read that started before the mark), and a new comment on the same thread (a newer
// `updatedAt`) shows again. A key is forgotten once an answer no longer has it.
import type {
  GithubInbox,
  GithubMarkRead,
  GithubRepoRead,
  PrItem,
  UnreadThread,
} from "../../ipc/types";
import type { NoticeLevel } from "../../state/notices";
import type { Source } from "../../state/sources";
import { toIpcError } from "../../ipc/errors";

type Items = Extract<GithubInbox, { kind: "items" }>;

/** A notification thread as one mark: its id and its last update. */
export type ThreadRef = UnreadThread & { repo: string };

export const readKey = (t: UnreadThread): string => `${t.threadId}@${t.updatedAt}`;

/** Every thread the inbox has unread, with its repository: the notifications, then the items' threads. */
export function threadsOf(inbox: GithubInbox): ThreadRef[] {
  if (inbox.kind !== "items") return [];
  const refs: ThreadRef[] = [];
  for (const n of inbox.notifications)
    if (n.threadId !== null)
      refs.push({ threadId: n.threadId, updatedAt: n.updatedAt, repo: n.repo });
  for (const p of [...inbox.reviewRequests, ...inbox.mentions, ...inbox.mine])
    for (const t of p.unreadThreads) refs.push({ ...t, repo: p.repo });
  return refs;
}

/** The inbox without the notifications in `read`; an item whose every thread is read is no longer unread. The same
 * object when nothing is left out. */
export function withoutRead(inbox: GithubInbox, read: ReadonlySet<string>): GithubInbox {
  if (inbox.kind !== "items" || read.size === 0) return inbox;
  let changed = false;
  const notifications = inbox.notifications.filter((n) => {
    const out =
      n.threadId !== null && read.has(readKey({ threadId: n.threadId, updatedAt: n.updatedAt }));
    changed ||= out;
    return !out;
  });
  const items = (list: PrItem[]) =>
    list.map((p) => {
      const left = p.unreadThreads.filter((t) => !read.has(readKey(t)));
      if (left.length === p.unreadThreads.length) return p;
      changed = true;
      return { ...p, unreadThreads: left, unread: p.unread && left.length > 0 };
    });
  const next: Items = {
    ...inbox,
    reviewRequests: items(inbox.reviewRequests),
    mentions: items(inbox.mentions),
    mine: items(inbox.mine),
    notifications,
  };
  return changed ? next : inbox;
}

/** GitHub's own time form, as `last_read_at` takes it. */
const GITHUB_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;

/** "Mark all as read" per repository of the project: up to the newest notification shown there (GitHub's own
 * clock), so one that came after the list was read stays unread. Repositories with nothing shown are not asked. */
export function repoReads(inbox: GithubInbox): GithubRepoRead[] {
  if (inbox.kind !== "items") return [];
  const newest = new Map<string, GithubRepoRead>();
  for (const t of threadsOf(inbox)) {
    const repo = inbox.repos.find((r) => r.toLowerCase() === t.repo.toLowerCase());
    if (!repo || !GITHUB_TIME.test(t.updatedAt)) continue;
    const seen = newest.get(repo);
    if (!seen || t.updatedAt > seen.lastReadAt) newest.set(repo, { repo, lastReadAt: t.updatedAt });
  }
  return inbox.repos.flatMap((r) => newest.get(r) ?? []);
}

export interface MarkReadServices {
  markRead(threads: string[]): Promise<GithubMarkRead>;
  markAllRead(projectId: string, repos: GithubRepoRead[]): Promise<GithubMarkRead>;
  notify(text: string, level?: NoticeLevel): void;
  /** "14:32" for a rate limit's end. */
  resetTime(resetAt: number): string;
}

interface Tracked {
  /** The last answer as the source fetched it (before hiding). */
  raw: GithubInbox | null;
  /** Marked (or being marked) as read: hidden. */
  keys: Set<string>;
  /** This module is writing the source's data (not an answer). */
  applying: boolean;
}

export interface Marker {
  /** Marks one notification or item's threads as read; `what` names it in a notice. */
  mark(projectId: string, threads: UnreadThread[], what: string): Promise<GithubMarkRead | null>;
  /** Marks every notification of the project's repositories shown now as read. */
  markAll(projectId: string): Promise<GithubMarkRead | null>;
}

const failed = (e: unknown): GithubMarkRead => ({ kind: "failed", message: toIpcError(e).message });

export function createMarker(
  sourceOf: (projectId: string) => Source<GithubInbox> | null,
  services: MarkReadServices,
): Marker {
  // Weak: a closed project's source goes with its marks.
  const tracked = new WeakMap<Source<GithubInbox>, Tracked>();

  /** Shows the source's last answer without the marked notifications. */
  const apply = (source: Source<GithubInbox>, t: Tracked) => {
    if (t.raw === null) return;
    const next = withoutRead(t.raw, t.keys);
    if (next === source.store.getState().data) return;
    t.applying = true;
    try {
      source.store.setState({ data: next });
    } finally {
      t.applying = false;
    }
  };

  const track = (source: Source<GithubInbox>): Tracked => {
    let t = tracked.get(source);
    if (t) return t;
    const created: Tracked = {
      raw: source.store.getState().data,
      keys: new Set(),
      applying: false,
    };
    tracked.set(source, created);
    source.store.subscribe((s, prev) => {
      if (created.applying || s.data === prev.data) return;
      created.raw = s.data;
      if (s.data === null) return;
      // A key the new answer no longer has is done with: read on GitHub, or changed by newer activity.
      const present = new Set(threadsOf(s.data).map(readKey));
      for (const k of created.keys) if (!present.has(k)) created.keys.delete(k);
      apply(source, created);
    });
    t = created;
    return t;
  };

  /** Hides `keys`, sends, and on anything but success shows them again and says why. */
  const run = async (
    projectId: string,
    keys: string[],
    send: () => Promise<GithubMarkRead>,
    what: string,
    requests: number,
  ): Promise<GithubMarkRead | null> => {
    const source = sourceOf(projectId);
    if (!source || keys.length === 0) return null;
    const t = track(source);
    const added = keys.filter((k) => !t.keys.has(k));
    for (const k of added) t.keys.add(k);
    apply(source, t);
    const result = await send().catch(failed);
    if (result.kind === "done") return result;
    for (const k of added) t.keys.delete(k);
    apply(source, t);
    const why = (text: string) => `Could not mark ${what} as read: ${text}`;
    switch (result.kind) {
      case "failed":
        services.notify(why(result.message), "error");
        break;
      case "unknown":
        services.notify(
          `GitHub gave no clear answer whether ${what} ${requests > 1 ? "were" : "was"} marked as read (${result.message}). It was not sent again; the list is read again.`,
          "warning",
        );
        break;
      case "notLoggedIn":
        services.notify(
          why("gh is not logged in, or GitHub no longer accepts its login (run gh auth login)."),
          "error",
        );
        break;
      case "ghMissing":
        services.notify(why("the GitHub CLI (gh) was not found."), "error");
        break;
      case "rateLimited":
        services.notify(
          why(
            result.resetAt !== null
              ? `GitHub's rate limit is reached; it asks to wait until ${services.resetTime(result.resetAt)}.`
              : "GitHub's rate limit is reached; it asks to wait a few minutes.",
          ),
          "warning",
        );
        break;
    }
    // What GitHub has now: after an unclear end, a lost login or gh gone (the widget shows that state), and after a
    // failure part-way through several requests. A rate limit is not asked again.
    if (
      result.kind === "unknown" ||
      result.kind === "notLoggedIn" ||
      result.kind === "ghMissing" ||
      (result.kind === "failed" && requests > 1)
    )
      source.trigger();
    return result;
  };

  return {
    mark: (projectId, threads, what) =>
      run(
        projectId,
        threads.map(readKey),
        () => services.markRead(threads.map((t) => t.threadId)),
        what,
        threads.length,
      ),
    markAll: async (projectId) => {
      const source = sourceOf(projectId);
      const data = source?.store.getState().data;
      if (!data) return null;
      const repos = repoReads(data);
      if (repos.length === 0) return null;
      const keys = threadsOf(data)
        .filter((t) => repos.some((r) => r.repo.toLowerCase() === t.repo.toLowerCase()))
        .map(readKey);
      const result = await run(
        projectId,
        keys,
        () => services.markAllRead(projectId, repos),
        "the notifications",
        repos.length,
      );
      if (result?.kind === "done")
        services.notify(
          repos.length > 1
            ? `The notifications of ${repos.length} repositories are marked as read.`
            : `The notifications of ${repos[0]!.repo} are marked as read.`,
          "info",
        );
      return result;
    },
  };
}
