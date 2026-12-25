// When the user says so, or a second after they opened it here; one request each, never sent again.
// The rows go at once; a failure brings them back. A mark is `threadId@updatedAt`, so it hides a
// read that started before it, and newer activity on the thread shows again.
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

type ThreadRef = UnreadThread & { repo: string };

const readKey = (t: UnreadThread): string => `${t.threadId}@${t.updatedAt}`;

/** The notifications, then the items' threads. */
function threadsOf(inbox: GithubInbox): ThreadRef[] {
  if (inbox.kind !== "items") return [];
  const refs: ThreadRef[] = [];
  for (const n of inbox.notifications)
    if (n.threadId !== null)
      refs.push({ threadId: n.threadId, updatedAt: n.updatedAt, repo: n.repo });
  for (const p of [...inbox.reviewRequests, ...inbox.mentions, ...inbox.mine])
    for (const t of p.unreadThreads) refs.push({ ...t, repo: p.repo });
  return refs;
}

/**
 * An item whose every thread is read is no longer unread. The same object when nothing is left out.
 */
function withoutRead(inbox: GithubInbox, read: ReadonlySet<string>): GithubInbox {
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

/**
 * Up to the newest notification shown (GitHub's own clock), so one that came after the list was
 * read stays unread. Repositories with nothing shown are not asked.
 */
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

interface MarkReadServices {
  markRead(threads: string[]): Promise<GithubMarkRead>;
  markAllRead(projectId: string, repos: GithubRepoRead[]): Promise<GithubMarkRead>;
  notify(text: string, level?: NoticeLevel): void;
  /** "14:32" */
  resetTime(resetAt: number): string;
}

interface Tracked {
  /** As the source fetched it (before hiding). */
  raw: GithubInbox | null;
  /** Marked (or being marked) as read: hidden. */
  keys: Set<string>;
  /** This module is writing the source's data (not an answer). */
  applying: boolean;
}

export interface Marker {
  /** `what` names it in a notice. */
  mark(projectId: string, threads: UnreadThread[], what: string): Promise<GithubMarkRead | null>;
  /** It was opened in Kodare: marked once a second click cannot come, which would hit the row below. */
  opened(projectId: string, threads: UnreadThread[], what: string): void;
  /** Those shown now, of the project's repositories. */
  markAll(projectId: string): Promise<GithubMarkRead | null>;
}

const OPENED_MS = 1000;

const failed = (e: unknown): GithubMarkRead => ({ kind: "failed", message: toIpcError(e).message });

export function createMarker(
  sourceOf: (projectId: string) => Source<GithubInbox> | null,
  services: MarkReadServices,
): Marker {
  // Weak: a closed project's source goes with its marks.
  const tracked = new WeakMap<Source<GithubInbox>, Tracked>();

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
      // A key the new answer no longer has is done with: read on GitHub, or changed by newer
      // activity.
      const present = new Set(threadsOf(s.data).map(readKey));
      for (const k of created.keys) if (!present.has(k)) created.keys.delete(k);
      apply(source, created);
    });
    t = created;
    return t;
  };

  /** On anything but success `keys` are shown again. */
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
          `GitHub gave no clear answer about ${what} (${result.message}). Check the list.`,
          "warning",
        );
        break;
      case "notLoggedIn":
        services.notify(why("not logged in (run gh auth login)"), "error");
        break;
      case "ghMissing":
        services.notify(why("GitHub CLI not found"), "error");
        break;
      case "rateLimited":
        services.notify(
          why(
            result.resetAt !== null
              ? `rate limit until ${services.resetTime(result.resetAt)}.`
              : "rate limit reached.",
          ),
          "warning",
        );
        break;
    }
    // What GitHub has now, when the end was unclear or only a part went through. A rate limit is
    // not asked again.
    if (
      result.kind === "unknown" ||
      result.kind === "notLoggedIn" ||
      result.kind === "ghMissing" ||
      (result.kind === "failed" && requests > 1)
    )
      source.trigger();
    return result;
  };

  const mark: Marker["mark"] = (projectId, threads, what) =>
    run(
      projectId,
      threads.map(readKey),
      () => services.markRead(threads.map((t) => t.threadId)),
      what,
      threads.length,
    );
  const opened = new Map<string, ReturnType<typeof setTimeout>>();

  return {
    mark,
    opened: (projectId, threads, what) => {
      const key = threads.map(readKey).join();
      clearTimeout(opened.get(key));
      const then = () => {
        opened.delete(key);
        void mark(projectId, threads, what);
      };
      opened.set(key, setTimeout(then, OPENED_MS));
    },
    markAll: async (projectId) => {
      const source = sourceOf(projectId);
      const data = source?.store.getState().data;
      if (!data) return null;
      const repos = repoReads(data);
      if (repos.length === 0) return null;
      const keys = threadsOf(data)
        .filter((t) => repos.some((r) => r.repo.toLowerCase() === t.repo.toLowerCase()))
        .map(readKey);
      return run(
        projectId,
        keys,
        () => services.markAllRead(projectId, repos),
        "the notifications",
        repos.length,
      );
    },
  };
}
