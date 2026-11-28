// The GitHub widget (T-CHG-13, D-098), scoped to the project (H9, D-145): for the project's own github.com
// repositories (its Git remotes, `origin` first) the pull requests waiting for the user's review, open issues and pull
// requests mentioning the user, the user's own open pull requests and unread notifications (review requests and
// mentions first), read through the user's `gh` CLI. Nothing global: a project without a github.com remote shows
// nothing. A pull request opens as a document (title, description, reviews, comments and review threads); an issue
// or any other notification opens on github.com in the browser. A list GitHub has more of says "showing N of M"
// (REQ-GH-04).
// Settings, per project (D-102, D-103): `workspace.github.notifications` hides the notifications,
// `workspace.github.showOwner` off names a repository without its owner ("hello#7"; the tooltip keeps the full name).
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { GithubInbox, GithubNotification, PrItem } from "../../ipc/types";
import { DEFAULT_GITHUB_PREFS, type ProjectSettingsStore } from "../../state/projectSettingsStore";
import { createSource, type Source } from "../../state/sources";
import { githubPrView, validRepo } from "../../state/documents";
import { visible } from "../git/visible";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";

export interface GithubWidgetServices {
  /** Opens an address on github.com in the system browser. */
  openUrl(url: string): Promise<void>;
  notify(text: string): void;
  /** Each project's own settings (`workspace.github`); without them, or before a project's are read, the defaults. */
  projectSettings?: ProjectSettingsStore;
}

const NO_SETTINGS: ProjectSettingsStore = createStore(() => ({ byProject: {} }));

/** "octo/hello" as shown: without the owner ("hello") unless `showOwner`. */
export function repoName(repo: string, showOwner: boolean): string {
  const slash = repo.indexOf("/");
  return visible(showOwner || slash < 0 ? repo : repo.slice(slash + 1));
}

/** "review_requested" → "review requested". */
const reasonText = (reason: string): string => visible(reason.replace(/_/g, " "));

/** A list's count: "3", or "showing 3 of 120" when GitHub has more than were fetched (REQ-GH-04). */
function Count({ shown, total }: { shown: number; total: number }) {
  return (
    <span className="activity__count">
      {total > shown ? `showing ${shown} of ${total}` : shown}
    </span>
  );
}

type OpenPr = (pr: { repo: string; number: number }) => void;

function PrList({
  label,
  items,
  total,
  open,
  services,
  empty,
  showOwner,
}: {
  label: string;
  items: PrItem[];
  total: number;
  open?: OpenPr;
  services: GithubWidgetServices;
  empty: string;
  showOwner: boolean;
}) {
  return (
    <section className="github__group" aria-label={label}>
      <h4 className="github__heading">
        {label} <Count shown={items.length} total={total} />
      </h4>
      {items.length === 0 ? (
        <p className="widget__note">{empty}</p>
      ) : (
        <ul className="github__list">
          {items
            .filter((p) => validRepo(p.repo))
            .map((p) => {
              const pr = p.pullRequest;
              const act = () => {
                if (pr) open?.(p);
                else if (p.url)
                  services
                    .openUrl(p.url)
                    .catch(() => services.notify(`Could not open ${visible(p.url)}`));
              };
              return (
                <li key={`${p.repo}#${p.number}`} className="github__row">
                  <button
                    type="button"
                    className="github__open"
                    title={pr ? `Open ${p.repo}#${p.number}` : "Open on github.com"}
                    disabled={pr ? !open : !p.url}
                    onClick={act}
                  >
                    <span className="github__repo">
                      {repoName(p.repo, showOwner)}#{p.number}
                    </span>{" "}
                    {visible(p.title)}
                    {p.draft && <span className="github__draft"> draft</span>}
                    {!pr && <span className="github__reason"> · issue</span>}
                  </button>
                </li>
              );
            })}
        </ul>
      )}
    </section>
  );
}

function Notifications({
  items,
  more,
  open,
  services,
  showOwner,
}: {
  items: GithubNotification[];
  more: boolean;
  open?: OpenPr;
  services: GithubWidgetServices;
  showOwner: boolean;
}) {
  return (
    <section className="github__group" aria-label="Notifications">
      <h4 className="github__heading">
        Notifications{" "}
        <span className="activity__count">
          {more ? `showing the first ${items.length}` : items.length}
        </span>
      </h4>
      {items.length === 0 ? (
        <p className="widget__note">No unread notifications.</p>
      ) : (
        <ul className="github__list">
          {items.map((n, i) => {
            const pr = n.prNumber !== null && validRepo(n.repo) ? n.prNumber : null;
            const act = () => {
              if (pr !== null && open) open({ repo: n.repo, number: pr });
              else if (n.url)
                services
                  .openUrl(n.url)
                  .catch(() => services.notify(`Could not open ${visible(n.url ?? "")}`));
            };
            return (
              <li key={i} className="github__row">
                <button
                  type="button"
                  className="github__open"
                  title={pr !== null ? `Open ${n.repo}#${pr}` : "Open on github.com"}
                  disabled={pr === null && !n.url}
                  onClick={act}
                >
                  <span className="github__repo">{repoName(n.repo, showOwner)}</span>{" "}
                  {visible(n.title)}
                  <span className="github__reason"> · {reasonText(n.reason)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function GithubBody({
  projectId,
  data,
  openView,
  services,
}: WidgetBodyProps<GithubInbox> & { services: GithubWidgetServices }) {
  const prefs =
    useStore(services.projectSettings ?? NO_SETTINGS, (s) => s.byProject[projectId]?.github) ??
    DEFAULT_GITHUB_PREFS;
  if (data.kind === "noRepository")
    return (
      <p className="widget__note">
        No GitHub repository for this project: none of its Git remotes is on github.com. The widget
        lists only the project&apos;s own repository.
      </p>
    );
  if (data.kind === "ghMissing")
    return (
      <p className="widget__note">
        The GitHub CLI (gh) was not found on PATH. Install it (e.g. <code>sudo dnf install gh</code>
        ) and run <code>gh auth login</code>.
      </p>
    );
  if (data.kind === "notLoggedIn")
    return (
      <p className="widget__note">
        gh is not logged in: run <code>gh auth login</code> in a terminal.
      </p>
    );
  const open = openView
    ? (pr: { repo: string; number: number }) => openView(githubPrView(pr.repo, pr.number))
    : undefined;
  return (
    <>
      <p className="widget__note github__repos" title={data.repos.join(", ")}>
        {data.repos.map((r) => visible(r)).join(", ")}
      </p>
      <PrList
        label="Review requests"
        items={data.reviewRequests}
        total={data.totalReviewRequests}
        open={open}
        services={services}
        empty="Nothing waits for your review."
        showOwner={prefs.showOwner}
      />
      <PrList
        label="Mentions"
        items={data.mentions}
        total={data.totalMentions}
        open={open}
        services={services}
        empty="No open issue or pull request mentions you."
        showOwner={prefs.showOwner}
      />
      <PrList
        label="Your pull requests"
        items={data.mine}
        total={data.totalMine}
        open={open}
        services={services}
        empty="No open pull requests."
        showOwner={prefs.showOwner}
      />
      {prefs.notifications && (
        <Notifications
          items={data.notifications}
          more={data.moreNotifications}
          open={open}
          services={services}
          showOwner={prefs.showOwner}
        />
      )}
    </>
  );
}

/** Before a project's session exists: never answers (the widget shows it loading). */
const NO_SOURCE: Source<GithubInbox> = createSource<GithubInbox>({
  fetch: () => new Promise<GithubInbox>(() => undefined),
  interval: null,
});

/** The GitHub widget; `source`: each project's own (its repositories, H9), or one for every project (tests). */
export const githubWidget = (
  source: Source<GithubInbox> | ((projectId: string) => Source<GithubInbox> | null),
  services: GithubWidgetServices,
): WidgetDefinition =>
  defineWidget<GithubInbox>({
    id: "github",
    title: "GitHub",
    source: (projectId) =>
      typeof source === "function" ? (source(projectId) ?? NO_SOURCE) : source,
    count: (d, projectId) => {
      if (d.kind !== "items") return null;
      const notes =
        services.projectSettings?.getState().byProject[projectId]?.github.notifications ?? true;
      return d.reviewRequests.length + d.mentions.length + (notes ? d.notifications.length : 0);
    },
    emptyText: "",
    Body: (props) => <GithubBody {...props} services={services} />,
  });
