// The GitHub widget (T-CHG-13, D-098), scoped to the project (H9, D-145): for the project's own github.com
// repositories (its Git remotes, `origin` first) the pull requests waiting for the user's review, open issues and pull
// requests mentioning the user, the user's own open pull requests and unread notifications (review requests and
// mentions first), read through the user's `gh` CLI. Nothing global: a project without a github.com remote shows
// nothing. A pull request opens as a document (title, description, reviews, comments and review threads); an issue
// or any other notification opens on github.com in the browser. A list GitHub has more of says "showing N of M"
// (REQ-GH-04). A notification about a listed item marks that row "unread" instead of being listed twice, and reasons
// are plain words (T-INV-37, WA-22); no Git, no repository, a Git failure, an expired login and a rate limit each
// have their own sentence (WA-19).
// A notification, or an item's unread mark, can be marked as read, and "Mark all as read" marks the project's
// repositories up to the newest notification shown (T-INV-39, WA-16): on a click only, one request each, never sent
// again; the rows go at once and come back with a notice when GitHub refuses (`markRead.ts`). Opening marks nothing.
// Settings, per project (D-102, D-103): `workspace.github.notifications` hides the notifications,
// `workspace.github.showOwner` off names a repository without its owner ("hello#7"; the tooltip keeps the full name),
// `workspace.github.repos` ticks the repositories asked among those of the Git repositories under the project folder
// (TASK-000031; unset: the root's remotes) — with several, each row names its repository; none ticked (or none still
// found) has its own sentence.
// T-INV-38 (WA-20, WA-21, WA-29): two-line rows — the kind (PR, draft, issue, …) and the title, then the number, author,
// age and marks; the full title in the tooltip. Empty groups are hidden, and with nothing at all one line says so. A
// project with one repository leaves it out of the rows (it is on the top line). `gh auth login` has a Copy button;
// a project without GitHub offers "Open GitHub settings" (where the widget is hidden for it).
// T-INV-46 (WA-36): each group is one tab stop — Up / Down / Home / End between its rows, Right to a row's "Mark as
// read" (`useRovingRows`).
import { Fragment, type ReactNode } from "react";
import { useRovingRows, type RovingRows } from "../useRovingRows";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type {
  GithubInbox,
  GithubMarkRead,
  GithubNotification,
  GithubRepoRead,
  PrItem,
} from "../../ipc/types";
import type { NoticeLevel } from "../../state/notices";
import { DEFAULT_GITHUB_PREFS, type ProjectSettingsStore } from "../../state/projectSettingsStore";
import type { Source } from "../../state/sources";
import { githubPrView, validRepo } from "../../state/documents";
import { visible } from "../git/visible";
import { gitMissingText, NOT_REPOSITORY_TEXT, THEN_REFRESH } from "../states";
import { selectableRow } from "../../ui/selection";
import {
  defineWidget,
  type SettingsLink,
  type WidgetBodyProps,
  type WidgetDefinition,
} from "../registry";
import { SettingsButton } from "../SettingsButton";
import { ageText, useNow } from "../WidgetFrame";
import { toIpcError } from "../../ipc/errors";
import { createMarker, repoReads, type Marker } from "./markRead";

export interface GithubWidgetServices {
  /** Opens an address on github.com in the system browser. */
  openUrl(url: string): Promise<void>;
  notify(text: string, level?: NoticeLevel): void;
  /** Puts text on the clipboard ("Copy" beside `gh auth login`, WA-29); without it, no button. */
  copy?(text: string): Promise<void>;
  /** Marks notification threads as read on GitHub (`github_mark_read`, T-INV-39); without it, no "Mark as read". */
  markRead?(threads: string[]): Promise<GithubMarkRead>;
  /** "Mark all as read" for the project's repositories (`github_mark_all_read`). */
  markAllRead?(projectId: string, repos: GithubRepoRead[]): Promise<GithubMarkRead>;
  /** Each project's own settings (`workspace.github`); without them, or before a project's are read, the defaults. */
  projectSettings?: ProjectSettingsStore;
}

const NO_SETTINGS: ProjectSettingsStore = createStore(() => ({ byProject: {} }));

/** "octo/hello" as shown: without the owner ("hello") unless `showOwner`. */
export function repoName(repo: string, showOwner: boolean): string {
  const slash = repo.indexOf("/");
  return visible(showOwner || slash < 0 ? repo : repo.slice(slash + 1));
}

/** Where the GitHub CLI's install instructions are, for every distribution (WA-19). */
export const GH_INSTALL_URL = "https://cli.github.com";

/** Why GitHub notified, in plain words (WA-22): "review_requested" → "review requested", "author" → "your pull
 * request". An unknown reason is shown with its underscores as spaces. */
export function reasonText(reason: string, subjectType: string): string {
  switch (reason) {
    case "review_requested":
      return "review requested";
    case "approval_requested":
      return "approval requested";
    case "mention":
      return "mentioned";
    case "team_mention":
      return "your team mentioned";
    case "author":
      return subjectType === "PullRequest"
        ? "your pull request"
        : subjectType === "Issue"
          ? "your issue"
          : "yours";
    case "comment":
      return "you commented";
    case "assign":
      return "assigned to you";
    case "state_change":
      return "you changed its state";
    case "ci_activity":
      return "CI";
    case "subscribed":
    case "manual":
      return "subscribed";
    case "security_alert":
      return "security alert";
    default:
      return visible(reason.replace(/_/g, " "));
  }
}

/** What a notification is about, as a short mark; none for a pull request (the usual subject). */
export function subjectText(subjectType: string): string | null {
  switch (subjectType) {
    case "PullRequest":
    case "":
      return null;
    case "Issue":
      return "issue";
    case "Release":
      return "release";
    case "Discussion":
      return "discussion";
    case "Commit":
      return "commit";
    case "CheckSuite":
      return "CI run";
    case "RepositoryVulnerabilityAlert":
    case "RepositoryDependabotAlertsThread":
      return "security alert";
    default:
      // "SomeType" → "some type".
      return visible(subjectType.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase());
  }
}

/** "14:32": when a rate limit ends, in local time. */
export function resetTime(resetAt: number): string {
  return new Date(resetAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** A list's count: "3", or "showing 3 of 120" when GitHub has more than were fetched (REQ-GH-04). */
function Count({ shown, total }: { shown: number; total: number }) {
  return (
    <span className="activity__count">
      {total > shown ? `showing ${shown} of ${total}` : shown}
    </span>
  );
}

type OpenPr = (pr: { repo: string; number: number }) => void;

/** "Mark as read" beside a row (T-INV-39): a click sends it at once (no preview, DEC-000014). */
function MarkButton({
  label,
  onMark,
  roving,
}: {
  label: string;
  onMark: () => void;
  /** Its place in the row's keys (Right from the row, T-INV-46). */
  roving: ReturnType<RovingRows["side"]>;
}) {
  return (
    <button
      type="button"
      className="github__mark"
      {...roving}
      title="Mark as read"
      aria-label={`Mark ${label} as read`}
      onClick={onMark}
    >
      ✓
    </button>
  );
}

/** What an item is, as the row's first word (WA-20): "draft", "PR" or "issue". */
export function itemKind(p: Pick<PrItem, "draft" | "pullRequest">): string {
  if (!p.pullRequest) return "issue";
  return p.draft ? "draft" : "PR";
}

/** What a notification is about, as the row's first word: "PR", "issue", "release", … */
export const notificationKind = (subjectType: string): string => subjectText(subjectType) ?? "PR";

/** "3 h ago" from GitHub's time, measured at `now`; null when the time does not parse. */
export function ageOf(iso: string, now: number): string | null {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : ageText(Math.max(0, now - t));
}

/** How rows name their repository: left out when it is the project's only one (WA-21), else as `showOwner` says. */
interface RepoShown {
  /** The project's only repository (lower case), or null with several. */
  only: string | null;
  showOwner: boolean;
}

const repoLabel = (repo: string, shown: RepoShown): string =>
  shown.only !== null && repo.toLowerCase() === shown.only ? "" : repoName(repo, shown.showOwner);

/**
 * One row (WA-20): line 1 the kind (a word, so not colour alone) and the title, which may wrap to two lines; line 2,
 * dimmed, the number, author, age and marks. The tooltip carries the full name and title; the age's the local time.
 */
function Row({
  kind,
  title,
  tooltip,
  meta,
  disabled,
  act,
  mark,
  roving,
}: {
  kind: string;
  title: string;
  tooltip: string;
  /** Line 2's parts, joined by " · " (empty ones left out). */
  meta: ReactNode[];
  disabled: boolean;
  act(): void;
  mark?: ReactNode;
  /** The row's place in its list's keys (T-INV-46). */
  roving: ReturnType<RovingRows["row"]>;
}) {
  const parts = meta.filter((m) => m !== null && m !== false && m !== "");
  return (
    <li className="github__row">
      <button
        type="button"
        className="github__open"
        title={tooltip}
        // Reachable with the arrow keys even when it opens nothing: not `disabled`.
        aria-disabled={disabled || undefined}
        {...roving}
        {...selectableRow(() => {
          if (!disabled) act();
        })}
      >
        <span className="github__line">
          <span className="github__kind">{kind}</span>{" "}
          <span className="github__title">{title}</span>
        </span>{" "}
        {parts.length > 0 && (
          <span className="github__meta">
            {parts.map((m, i) => (
              <Fragment key={i}>
                {i > 0 && " · "}
                {m}
              </Fragment>
            ))}
          </span>
        )}
      </button>
      {mark}
    </li>
  );
}

/** An age with the local time in its tooltip (WA-38: relative in lists, absolute in tooltips); null (no part of the
 * line, no separator) when GitHub's time does not parse. */
function age(iso: string, now: number): ReactNode {
  const text = ageOf(iso, now);
  if (text === null) return null;
  return (
    <span key="age" title={new Date(Date.parse(iso)).toLocaleString()}>
      {text}
    </span>
  );
}

function PrList({
  label,
  items,
  total,
  open,
  services,
  repos,
  now,
  showUnread,
  markRead,
}: {
  label: string;
  items: PrItem[];
  total: number;
  open?: OpenPr;
  services: GithubWidgetServices;
  repos: RepoShown;
  now: number;
  /** Mark an item with an unread notification (the notifications are shown). */
  showUnread: boolean;
  /** Marks an unread item's notification threads as read (none: no button). */
  markRead?: (item: PrItem) => void;
}) {
  const rows = items.filter((p) => validRepo(p.repo));
  const roving = useRovingRows(rows.length);
  // An empty group is left out (WA-21, D-196); the body says when all are.
  if (rows.length === 0) return null;
  return (
    <section className="github__group" aria-label={label}>
      <h4 className="github__heading">
        {label} <Count shown={items.length} total={total} />
      </h4>
      <ul className="github__list">
        {rows.map((p, i) => {
          const pr = p.pullRequest;
          const act = () => {
            if (pr) open?.(p);
            else if (p.url)
              services
                .openUrl(p.url)
                .catch(() => services.notify(`Could not open ${visible(p.url)}`));
          };
          const repo = repoLabel(p.repo, repos);
          const unread = showUnread && p.unread;
          return (
            <Row
              key={`${p.repo}#${p.number}`}
              kind={itemKind(p)}
              title={visible(p.title)}
              tooltip={`${visible(p.repo)}#${p.number}: ${visible(p.title)}${pr ? "" : " (opens on github.com)"}`}
              meta={[
                <span key="n" className="github__repo">
                  {repo}#{p.number}
                </span>,
                p.author !== "" && visible(p.author),
                age(p.updatedAt, now),
                unread && (
                  <span key="unread" className="github__unread">
                    unread
                  </span>
                ),
              ]}
              disabled={pr ? !open : !p.url}
              act={act}
              roving={roving.row(i)}
              mark={
                unread &&
                markRead &&
                p.unreadThreads.length > 0 && (
                  <MarkButton
                    label={`${p.repo}#${p.number}`}
                    onMark={() => markRead(p)}
                    roving={roving.side(i)}
                  />
                )
              }
            />
          );
        })}
      </ul>
    </section>
  );
}

function Notifications({
  items,
  more,
  open,
  services,
  repos,
  now,
  markRead,
  markAll,
}: {
  items: GithubNotification[];
  more: boolean;
  open?: OpenPr;
  services: GithubWidgetServices;
  repos: RepoShown;
  now: number;
  /** Marks one notification as read (none: no button). */
  markRead?: (n: GithubNotification & { threadId: string }) => void;
  /** Marks every notification shown, here and on the items, as read (none: nothing to mark). */
  markAll?: () => void;
}) {
  const roving = useRovingRows(items.length);
  return (
    <section className="github__group" aria-label="Notifications">
      <h4 className="github__heading">
        Notifications{" "}
        <span className="activity__count">
          {more ? `showing the first ${items.length}` : items.length}
        </span>
        {markAll && (
          <button type="button" className="github__mark-all" onClick={markAll}>
            Mark all as read
          </button>
        )}
      </h4>
      {items.length === 0 ? (
        // Shown only for "Mark all as read" (unread marks on the rows above).
        <p className="widget__note">No other unread notifications.</p>
      ) : (
        <ul className="github__list">
          {items.map((n, i) => {
            // A notification's thread is its key; one without (GitHub always sends one) keeps its place.
            const pr = n.prNumber !== null && validRepo(n.repo) ? n.prNumber : null;
            const act = () => {
              if (pr !== null && open) open({ repo: n.repo, number: pr });
              else if (n.url)
                services
                  .openUrl(n.url)
                  .catch(() => services.notify(`Could not open ${visible(n.url ?? "")}`));
            };
            const repo = repoLabel(n.repo, repos);
            return (
              <Row
                key={n.threadId ?? `#${i}`}
                kind={notificationKind(n.subjectType)}
                title={visible(n.title)}
                tooltip={`${visible(n.repo)}${pr !== null ? `#${pr}` : ""}: ${visible(n.title)}${pr !== null ? "" : " (opens on github.com)"}`}
                meta={[
                  (repo !== "" || pr !== null) && (
                    <span key="n" className="github__repo">
                      {repo}
                      {pr !== null && `#${pr}`}
                    </span>
                  ),
                  reasonText(n.reason, n.subjectType),
                  age(n.updatedAt, now),
                ]}
                disabled={pr === null && !n.url}
                act={act}
                roving={roving.row(i)}
                mark={
                  markRead &&
                  n.threadId !== null && (
                    <MarkButton
                      label={`"${visible(n.title)}"`}
                      onMark={() => markRead({ ...n, threadId: n.threadId! })}
                      roving={roving.side(i)}
                    />
                  )
                }
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** A command to run in a terminal, with "Copy" beside it (WA-29). */
function Command({ command, services }: { command: string; services: GithubWidgetServices }) {
  const { copy } = services;
  return (
    <span className="github__command">
      <code>{command}</code>
      {copy && (
        <button
          type="button"
          className="github__copy"
          aria-label={`Copy ${command}`}
          title="Copy to the clipboard"
          onClick={() =>
            void copy(command).then(
              () => services.notify(`Copied “${command}”.`, "info"),
              (e: unknown) =>
                services.notify(`Could not copy: ${toIpcError(e).message}`, "warning"),
            )
          }
        >
          Copy
        </button>
      )}
    </span>
  );
}

/** Settings › Project › GitHub: where the widget is hidden for a project without GitHub (WA-29, WB-34). */
export const GITHUB_SETTINGS: SettingsLink = {
  label: "Open GitHub settings",
  tab: "project",
  section: "settings-widget-github",
};

function GithubBody({
  projectId,
  data,
  openView,
  services,
  marker,
}: WidgetBodyProps<GithubInbox> & { services: GithubWidgetServices; marker: Marker | null }) {
  const prefs =
    useStore(services.projectSettings ?? NO_SETTINGS, (s) => s.byProject[projectId]?.github) ??
    DEFAULT_GITHUB_PREFS;
  // Ages tick while the lists are shown (WA-20).
  const now = useNow(data.kind === "items");
  const settings = (
    <SettingsButton projectId={projectId} openView={openView} link={GITHUB_SETTINGS} />
  );
  if (data.kind === "noRepository")
    return (
      <>
        <p className="widget__note">
          No GitHub repository for this project: none of its Git remotes is on github.com. The
          widget lists only the project&apos;s own repositories; those of Git repositories in
          folders under it can be ticked in its settings, where the widget can also be hidden for
          this project.
        </p>
        {settings}
      </>
    );
  if (data.kind === "noneChosen")
    return (
      <>
        <p className="widget__note">
          None of this project&apos;s GitHub repositories is ticked, or those ticked are no longer
          found under its folder. Tick the repositories to show in its GitHub settings.
        </p>
        {settings}
      </>
    );
  // No Git, no repository or a Git failure is said as such, not as "no GitHub repository" (WA-19).
  if (data.kind === "gitMissing")
    return (
      <p className="widget__note">
        {gitMissingText("this project's GitHub repository (Kodare finds it from the Git remotes)")}
      </p>
    );
  if (data.kind === "notRepository")
    return (
      <>
        <p className="widget__note">
          {NOT_REPOSITORY_TEXT} There are no remotes to find its GitHub repository from. Git
          repositories in folders under it can be ticked in its GitHub settings, or the widget can
          be hidden for this project there.
        </p>
        {settings}
      </>
    );
  if (data.kind === "gitFailed")
    return (
      <p className="widget__note">
        Kodare could not read this project&apos;s Git remotes: {visible(data.message)}
      </p>
    );
  if (data.kind === "ghMissing")
    return (
      <p className="widget__note">
        The GitHub CLI (gh) was not found on PATH. Install it (your distribution&apos;s package, or
        see{" "}
        <button
          type="button"
          className="github__link"
          onClick={() =>
            void services
              .openUrl(GH_INSTALL_URL)
              .catch(() => services.notify(`Could not open ${GH_INSTALL_URL}`))
          }
        >
          cli.github.com
        </button>
        ), then log in with <Command command="gh auth login" services={services} /> in a terminal.
      </p>
    );
  if (data.kind === "notLoggedIn")
    return (
      <p className="widget__note">
        gh is not logged in, or GitHub no longer accepts its login (expired or revoked). Log in with{" "}
        <Command command="gh auth login" services={services} /> in a terminal, {THEN_REFRESH}.
      </p>
    );
  if (data.kind === "rateLimited")
    return (
      <p className="widget__note">
        {data.resetAt !== null
          ? `GitHub's rate limit is reached: it asks to wait until ${resetTime(data.resetAt)}.`
          : "GitHub's rate limit is reached: it asks to wait a few minutes."}
      </p>
    );
  const open = openView
    ? (pr: { repo: string; number: number }) => openView(githubPrView(pr.repo, pr.number))
    : undefined;
  // Marking as read is offered with the notifications shown (their unread marks are hidden otherwise).
  const marks = prefs.notifications ? marker : null;
  const markItem = marks
    ? (p: PrItem) => void marks.mark(projectId, p.unreadThreads, `${visible(p.repo)}#${p.number}`)
    : undefined;
  const markNote = marks
    ? (n: GithubNotification & { threadId: string }) =>
        void marks.mark(
          projectId,
          [{ threadId: n.threadId, updatedAt: n.updatedAt }],
          `the notification "${visible(n.title)}"`,
        )
    : undefined;
  const markAll =
    marks && repoReads(data).length > 0 ? () => void marks.markAll(projectId) : undefined;
  const repoList = data.repos.map((r) => visible(r)).join(", ");
  const repos: RepoShown = {
    only: data.repos.length === 1 ? data.repos[0]!.toLowerCase() : null,
    showOwner: prefs.showOwner,
  };
  const listed = (items: PrItem[]) => items.some((p) => validRepo(p.repo));
  const notes = prefs.notifications && (data.notifications.length > 0 || markAll !== undefined);
  // Nothing in any group: one line instead of four empty headings (WA-21).
  if (!listed(data.reviewRequests) && !listed(data.mentions) && !listed(data.mine) && !notes)
    return (
      <p className="widget__note" title={data.repos.join(", ")}>
        Nothing needs your attention in {repoList}.
      </p>
    );
  const list = (label: string, items: PrItem[], total: number) => (
    <PrList
      label={label}
      items={items}
      total={total}
      open={open}
      services={services}
      repos={repos}
      now={now}
      showUnread={prefs.notifications}
      markRead={markItem}
    />
  );
  return (
    <>
      <p className="widget__note github__repos" title={data.repos.join(", ")}>
        {repoList}
      </p>
      {list("Review requests", data.reviewRequests, data.totalReviewRequests)}
      {list("Mentions", data.mentions, data.totalMentions)}
      {list("Your pull requests", data.mine, data.totalMine)}
      {notes && (
        <Notifications
          items={data.notifications}
          more={data.moreNotifications}
          open={open}
          services={services}
          repos={repos}
          now={now}
          markRead={markNote}
          markAll={markAll}
        />
      )}
    </>
  );
}

/** The GitHub widget; `source`: each project's own (its repositories, H9), or one for every project (tests). */
export const githubWidget = (
  source: Source<GithubInbox> | ((projectId: string) => Source<GithubInbox> | null),
  services: GithubWidgetServices,
): WidgetDefinition => {
  const sourceOf = (projectId: string) =>
    typeof source === "function" ? source(projectId) : source;
  const { markRead, markAllRead } = services;
  const marker =
    markRead && markAllRead
      ? createMarker(sourceOf, {
          markRead,
          markAllRead,
          notify: (text, level) => services.notify(text, level),
          resetTime,
        })
      : null;
  return defineWidget<GithubInbox>({
    id: "github",
    title: "GitHub",
    source: sourceOf,
    count: (d, projectId) => {
      if (d.kind !== "items") return null;
      const notes =
        services.projectSettings?.getState().byProject[projectId]?.github.notifications ?? true;
      // Each item once (WA-22): a notification about a listed item is not in `notifications`; one about the user's
      // own pull request counts through that row's unread mark.
      const unreadMine = d.mine.filter((p) => p.unread).length;
      return (
        d.reviewRequests.length +
        d.mentions.length +
        (notes ? d.notifications.length + unreadMine : 0)
      );
    },
    emptyText: "",
    Body: (props) => <GithubBody {...props} services={services} marker={marker} />,
  });
};
