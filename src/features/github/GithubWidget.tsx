// Only the project's own github.com repositories (its Git remotes, `origin` first), read through
// the user's `gh` CLI. Something is marked as read when the user says so or opens it here, one request
// each, never sent again. With several repositories each row names its own.
import { Fragment, type ReactNode } from "react";
import { Button } from "../../ui/common/Button";
import { useRovingRows, type RovingRows } from "../../ui/common/useRovingRows";
import type {
  GithubInbox,
  GithubMarkRead,
  GithubNotification,
  GithubRepoRead,
  PrItem,
} from "../../ipc/types";
import type { NoticeLevel } from "../../state/notices";
import type { Source } from "../../state/sources";
import { githubPrView, validRepo } from "../../state/documents";
import { visible } from "../../text/visible";
import { clockText } from "../../text/when";
import { GIT_MISSING_TEXT, NOT_REPOSITORY_TEXT } from "../../widgets/states";
import { StateNote } from "../../widgets/StateNote";
import { previewRow, selectableRow } from "../../ui/selection";
import {
  defineWidget,
  WIDGET_INFO,
  type WidgetBodyProps,
  type WidgetDefinition,
} from "../../widgets/registry";
import { ageText, useNow } from "../../ui/common/age";
import { createMarker, repoReads, type Marker } from "./markRead";
import { stampText } from "../../text/stamp";
import { ContextMenu, rowMenuEvents, useRowMenu, type MenuItem } from "../../ui/ContextMenu";
import { copyWithNotice, openWithNotice } from "../../ui/notify";

export interface GithubWidgetServices {
  openUrl(url: string): Promise<void>;
  notify(text: string, level?: NoticeLevel): void;
  /** Without it there is no "Copy" beside `gh auth login`. */
  copy?(text: string): Promise<void>;
  /** Without it there is no "Mark as read". */
  markRead?(threads: string[]): Promise<GithubMarkRead>;
  markAllRead?(projectId: string, repos: GithubRepoRead[]): Promise<GithubMarkRead>;
}

/** "octo/hello", or "hello" unless `showOwner`. */
function repoName(repo: string, showOwner: boolean): string {
  const slash = repo.indexOf("/");
  return visible(showOwner || slash < 0 ? repo : repo.slice(slash + 1));
}

/** The GitHub CLI's install instructions, for every distribution. */
const GH_INSTALL_URL = "https://cli.github.com";

/**
 * "review_requested" → "review requested", "author" → "your pull request"; an unknown reason with
 * its underscores as spaces.
 */
function reasonText(reason: string, subjectType: string): string {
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
    // Nothing the user was asked for.
    case "subscribed":
    case "manual":
      return "";
    case "security_alert":
      return "security alert";
    default:
      return visible(reason.replace(/_/g, " "));
  }
}

/** None for a pull request (the usual subject). */
function subjectText(subjectType: string): string | null {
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

/** "14:32", local time. */
export function resetTime(resetAt: number): string {
  return clockText(new Date(resetAt * 1000));
}

/** "3", or "3 of 120" when GitHub has more than were fetched. */
function Count({ shown, total }: { shown: number; total: number }) {
  return <span className="activity__count">{total > shown ? `${shown} of ${total}` : shown}</span>;
}

type OpenPr = (pr: { repo: string; number: number }, keep?: boolean) => void;

/** A click sends it at once. */
function MarkButton({
  label,
  onMark,
  roving,
}: {
  label: string;
  onMark: () => void;
  /** Right from the row. */
  roving: ReturnType<RovingRows["side"]>;
}) {
  return (
    <Button
      kind="icon"
      className="github__mark"
      {...roving}
      title="Mark as read"
      aria-label={`Mark ${label} as read`}
      onClick={onMark}
    >
      ✓
    </Button>
  );
}

/** "draft", "PR" or "issue". */
function itemKind(p: Pick<PrItem, "draft" | "pullRequest">): string {
  if (!p.pullRequest) return "issue";
  return p.draft ? "draft" : "PR";
}

/** "PR", "issue", "release", … */
const notificationKind = (subjectType: string): string => subjectText(subjectType) ?? "PR";

/** "3 h ago"; null when GitHub's time does not parse. */
function ageOf(iso: string, now: number): string | null {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : ageText(Math.max(0, now - t));
}

/** Left out when it is the project's only one, with its owner only when the owners differ. */
interface RepoShown {
  /** Lower case; null with several. */
  only: string | null;
  showOwner: boolean;
}

const repoLabel = (repo: string, shown: RepoShown): string =>
  shown.only !== null && repo.toLowerCase() === shown.only ? "" : repoName(repo, shown.showOwner);

/** What marks it as read: the user, or opening it here. */
type How = "mark" | "opened";

/** `open`: in Kodare; `read`: only while it is unread. */
function rowMenu(
  services: GithubWidgetServices,
  url: string | null,
  open: (() => void) | undefined,
  read: (() => void) | undefined,
): MenuItem[] {
  const items: MenuItem[] = [];
  if (open) items.push({ label: "Open", onSelect: open });
  if (url) {
    items.push({ label: "Open on GitHub", onSelect: () => openWithNotice(services, url) });
    if (services.copy)
      items.push({
        label: "Copy link",
        onSelect: () => copyWithNotice(services, url, "the link"),
      });
  }
  if (read) items.push({ label: "Mark as read", onSelect: () => read() });
  return items;
}

/** The kind is a word, so not colour alone. */
function Row({
  kind,
  title,
  tooltip,
  meta,
  disabled,
  act,
  inTab,
  menu: items,
  mark,
  roving,
}: {
  kind: string;
  title: string;
  tooltip: string;
  /** Line 2's parts, joined by " · " (empty ones left out). */
  meta: ReactNode[];
  disabled: boolean;
  act(keep?: boolean): void;
  /** It opens a tab here; else the browser. */
  inTab: boolean;
  menu: MenuItem[];
  mark?: ReactNode;
  roving: ReturnType<RovingRows["row"]>;
}) {
  const parts = meta.filter((m) => m !== null && m !== false && m !== "");
  const { menu, open, close } = useRowMenu<null>();
  return (
    <>
      <li
        className="github__row"
        {...rowMenuEvents((x, y, back) => {
          if (items.length > 0) open(null, x, y, back);
        })}
      >
        <button
          type="button"
          className="github__open"
          title={tooltip}
          // Reachable with the arrow keys even when it opens nothing: not `disabled`.
          aria-disabled={disabled || undefined}
          {...roving}
          {...(inTab && !disabled
            ? previewRow(act)
            : selectableRow(() => {
                if (!disabled) act();
              }))}
        >
          <span className="github__line">
            <span className="github__kind tag">{kind}</span>{" "}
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
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          heading={tooltip}
          label={`Actions for ${tooltip}`}
          items={items}
          back={menu.back}
          onClose={close}
        />
      )}
    </>
  );
}

/** Null when GitHub's time does not parse. */
function age(iso: string, now: number): ReactNode {
  const text = ageOf(iso, now);
  if (text === null) return null;
  return (
    <span key="age" title={stampText(iso)}>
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
  markRead,
}: {
  label: string;
  items: PrItem[];
  total: number;
  open?: OpenPr;
  services: GithubWidgetServices;
  repos: RepoShown;
  now: number;
  /** None: no button. */
  markRead?: (item: PrItem, how?: How) => void;
}) {
  const rows = items.filter((p) => validRepo(p.repo));
  const roving = useRovingRows(rows.length);
  // The body says when all groups are empty.
  if (rows.length === 0) return null;
  return (
    <section className="github__group" aria-label={label}>
      <h4 className="github__heading">
        {label} <Count shown={items.length} total={total} />
      </h4>
      <ul className="github__list">
        {rows.map((p, i) => {
          const pr = p.pullRequest;
          const repo = repoLabel(p.repo, repos);
          const unread = p.unread;
          const read =
            unread && markRead && p.unreadThreads.length > 0
              ? (how?: How) => markRead(p, how)
              : undefined;
          const act = (keep?: boolean) => {
            if (pr && open) {
              open(p, keep);
              read?.("opened");
            } else if (!pr && p.url) openWithNotice(services, p.url);
          };
          return (
            <Row
              key={`${p.repo}#${p.number}`}
              kind={itemKind(p)}
              title={visible(p.title)}
              tooltip={`${visible(p.repo)}#${p.number} · ${visible(p.title)}`}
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
              inTab={pr && open !== undefined}
              disabled={pr ? !open : !p.url}
              act={act}
              roving={roving.row(i)}
              menu={rowMenu(services, p.url, pr && open ? act : undefined, read)}
              mark={
                read && (
                  <MarkButton
                    label={`${p.repo}#${p.number}`}
                    onMark={() => read()}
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
  /** None: no button. */
  markRead?: (n: GithubNotification & { threadId: string }, how?: How) => void;
  /** Here and on the items; none: nothing to mark. */
  markAll?: () => void;
}) {
  const roving = useRovingRows(items.length);
  return (
    <section className="github__group" aria-label="Notifications">
      <h4 className="github__heading">
        Notifications{" "}
        {items.length > 0 && (
          <span className="activity__count">
            {items.length}
            {more && "+"}
          </span>
        )}
        {markAll && (
          <Button
            kind="quiet"
            className="button--compact github__mark-all"
            aria-label="Mark all as read"
            title="Mark all as read"
            onClick={markAll}
          >
            ✓ All
          </Button>
        )}
      </h4>
      {/* Without any, the heading is there for "Mark all as read" (unread marks on the rows
         above). */}
      {items.length > 0 && (
        <ul className="github__list">
          {items.map((n, i) => {
            // A notification's thread is its key; one without (GitHub always sends one) keeps its
            // place.
            const pr = n.prNumber !== null && validRepo(n.repo) ? n.prNumber : null;
            const { threadId } = n;
            const read =
              markRead && threadId !== null
                ? (how?: How) => markRead({ ...n, threadId }, how)
                : undefined;
            const act = (keep?: boolean) => {
              if (pr !== null && open) {
                open({ repo: n.repo, number: pr }, keep);
                read?.("opened");
              } else if (n.url) openWithNotice(services, n.url);
            };
            const repo = repoLabel(n.repo, repos);
            return (
              <Row
                key={n.threadId ?? `#${i}`}
                kind={notificationKind(n.subjectType)}
                title={visible(n.title)}
                tooltip={`${visible(n.repo)}${pr !== null ? `#${pr}` : ""} · ${visible(n.title)}`}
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
                inTab={pr !== null && open !== undefined}
                menu={rowMenu(services, n.url, pr !== null && open ? act : undefined, read)}
                mark={
                  read && (
                    <MarkButton
                      label={`"${visible(n.title)}"`}
                      onMark={() => read()}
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

function Command({ command, services }: { command: string; services: GithubWidgetServices }) {
  const { copy } = services;
  return (
    <div className="widget__actions">
      <code>{command}</code>
      {copy && (
        <Button
          aria-label={`Copy ${command}`}
          onClick={() => copyWithNotice(services, command, `“${command}”`)}
        >
          Copy
        </Button>
      )}
    </div>
  );
}

function GithubBody({
  projectId,
  data,
  openView,
  services,
  marker,
}: WidgetBodyProps<GithubInbox> & { services: GithubWidgetServices; marker: Marker | null }) {
  // Ages tick while the lists are shown.
  const now = useNow(data.kind === "items");
  if (data.kind === "noRepository") return <StateNote text="No github.com remote" />;
  if (data.kind === "gitMissing") return <StateNote text={GIT_MISSING_TEXT} />;
  if (data.kind === "notRepository") return <StateNote text={NOT_REPOSITORY_TEXT} />;
  if (data.kind === "gitFailed")
    return <p className="widget__note">Git failed: {visible(data.message)}</p>;
  if (data.kind === "ghMissing")
    return (
      <>
        <StateNote text="GitHub CLI not found" />
        <Button onClick={() => openWithNotice(services, GH_INSTALL_URL)}>Install guide</Button>
        <Command command="gh auth login" services={services} />
      </>
    );
  if (data.kind === "notLoggedIn")
    return (
      <>
        <StateNote text="Not logged in" />
        <Command command="gh auth login" services={services} />
      </>
    );
  if (data.kind === "rateLimited")
    return (
      <StateNote
        text={
          data.resetAt !== null
            ? `Rate limit until ${resetTime(data.resetAt)}`
            : "Rate limit reached"
        }
      />
    );
  const open = openView
    ? (pr: { repo: string; number: number }, keep = true) =>
        openView(githubPrView(pr.repo, pr.number), { keep })
    : undefined;
  const markItem = marker
    ? (p: PrItem, how: How = "mark") =>
        void marker[how](projectId, p.unreadThreads, `${visible(p.repo)}#${p.number}`)
    : undefined;
  const markNote = marker
    ? (n: GithubNotification & { threadId: string }, how: How = "mark") =>
        void marker[how](
          projectId,
          [{ threadId: n.threadId, updatedAt: n.updatedAt }],
          `the notification "${visible(n.title)}"`,
        )
    : undefined;
  const markAll =
    marker && repoReads(data).length > 0 ? () => void marker.markAll(projectId) : undefined;
  const repos: RepoShown = {
    only: data.repos.length === 1 ? data.repos[0]!.toLowerCase() : null,
    showOwner: new Set(data.repos.map((r) => r.split("/")[0]!.toLowerCase())).size > 1,
  };
  const listed = (items: PrItem[]) => items.some((p) => validRepo(p.repo));
  const notes = data.notifications.length > 0 || markAll !== undefined;
  const refused = [...new Set(data.refusedRepos.map((r) => r.reason))].map((reason) => {
    const names = data.refusedRepos.filter((r) => r.reason === reason).map((r) => visible(r.repo));
    const gone = `${names.length === 1 ? "it is" : "they are"} gone, renamed or closed to your login.`;
    return (
      <p key={reason ?? ""} className="widget__note">
        Could not read {names.join(", ")}: {reason === null ? gone : visible(reason)}
      </p>
    );
  });
  if (!listed(data.reviewRequests) && !listed(data.mentions) && !listed(data.mine) && !notes)
    return (
      <>
        <StateNote text="Nothing new" />
        {refused}
      </>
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
      markRead={markItem}
    />
  );
  return (
    <>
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
      {refused}
    </>
  );
}

/** No request goes to GitHub then. */
export const withoutRemote = (d: GithubInbox): boolean =>
  d.kind === "noRepository" || d.kind === "notRepository";

export const githubWidget = (
  sourceOf: (projectId: string) => Source<GithubInbox> | null,
  services: GithubWidgetServices,
): WidgetDefinition => {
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
    title: WIDGET_INFO.github.title,
    source: sourceOf,
    count: (d) => {
      if (d.kind !== "items") return null;
      const unreadMine = d.mine.filter((p) => p.unread).length;
      return d.reviewRequests.length + d.mentions.length + d.notifications.length + unreadMine;
    },
    counted: "to look at",
    absent: withoutRemote,
    emptyText: "",
    Body: (props) => <GithubBody {...props} services={services} marker={marker} />,
  });
};
