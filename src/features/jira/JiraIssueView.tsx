// Everything Jira sends is untrusted: plain fields through `visible()`, rich text as escaped
// Markdown in the sanitized preview, without images or attachments. Only "Publish" writes to Jira,
// once.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../ui/common/Button";
import { toIpcError } from "../../ipc/errors";
import { useRead } from "../../ui/useRead";
import type {
  JiraComment,
  JiraCommentResult,
  JiraCommentsResult,
  JiraIssueDetail,
  JiraIssueRef,
  JiraIssueResult,
} from "../../ipc/types";
import { fileSize } from "../../text/fileSize";
import { visible } from "../../text/visible";
import { categoryClass } from "./JiraWidget";
import { issueMarkdown, issueMenuItems, openWith } from "./issueActions";
import { validIssueKey } from "../../state/documents";
import { MenuButton } from "../../ui/MenuButton";
import {
  CommentCard,
  RemoteText,
  ReplyBox,
  type PublishOutcome,
} from "../../ui/documents/CommentCard";
import type { RemoteView } from "../../state/viewState";
import { useRemoteDocument } from "../../ui/documents/keptRemote";
import { useTransitions, type TransitionServices } from "./useTransitions";
import type { NoticeLevel } from "../../state/notices";
import { setRemoteTitle } from "../../state/remoteTitles";
import { JIRA_SETTINGS, settingsFix } from "./setup";
import { RemoteBar, RemoteShell } from "../../ui/documents/RemoteBar";
import { useViewFocus } from "../../ui/documents/viewFocus";
import { stampText } from "../../text/stamp";
import { ErrorLine, Loading } from "../../ui/common/loadStates";
import { LOADING_TEXT } from "../../text/loading";

export interface JiraIssueServices extends Partial<TransitionServices> {
  /** With the Jira site of the document's project. */
  issue(key: string, projectId: string): Promise<JiraIssueResult>;
  /** An issue that changed status anywhere (the widget's menu). */
  onChanged?(listener: (key: string) => void): () => void;
  openUrl(url: string): Promise<void>;
  notify(text: string, level?: NoticeLevel): void;
  /** Posts once; without it no reply box is shown. */
  comment?(key: string, body: string, projectId: string): Promise<JiraCommentResult>;
  /**
   * As the issue will show it (escaped Markdown); without it the text is previewed as plain text.
   */
  commentPreview?(body: string): Promise<string>;
  /** `startAt` counts from the newest. Without it there is no "Load older comments". */
  comments?(key: string, startAt: number, projectId: string): Promise<JiraCommentsResult>;
  /** Without it there is no copy menu. */
  copy?(text: string): Promise<void>;
  /** `keyboard`: the focus moves to the section. */
  openSettings?(projectId: string, keyboard: boolean): void;
}

export function JiraIssueView({
  projectId,
  issueKey,
  services,
  openIssue,
  trusted,
}: {
  projectId: string;
  issueKey: string;
  trusted?: boolean;
  services?: JiraIssueServices;
  openIssue?(key: string): void;
}) {
  const read = useCallback(
    () =>
      services ? services.issue(issueKey, projectId) : Promise.reject(new Error("no services")),
    [services, issueKey, projectId],
  );
  const onResult = (result: JiraIssueResult) => {
    if (result.kind === "issue")
      setRemoteTitle(projectId, `jira:${issueKey}`, visible(result.issue.summary));
  };
  const { kept, state, stale, held, release, refresh, readAt, reading, scroll } = useRemoteDocument(
    {
      projectId,
      heldKey: `view:jira:${issueKey}`,
      enabled: !!services,
      read,
      onResult,
      trusted,
    },
  );
  const change = useTransitions(
    projectId,
    services?.transitions && services.transition
      ? {
          transitions: services.transitions,
          transition: services.transition,
          notify: services.notify,
          changed: (key) => {
            refresh();
            services.changed?.(key);
          },
        }
      : undefined,
  );
  // A status change made elsewhere (the widget) reloads this document.
  useEffect(
    () => services?.onChanged?.((key) => key === issueKey && refresh()),
    [services, issueKey, refresh],
  );
  useViewFocus(!services || held || state.kind !== "loading" ? issueKey : null);
  if (!services) return <p className="documents__note">Jira is not available here</p>;
  if (held)
    return (
      <div className="documents__note">
        <p>{issueKey} is not loaded</p>
        <Button onClick={release}>Load issue</Button>
      </div>
    );
  const bar = (
    <RemoteBar
      title={`Jira issue ${issueKey}`}
      reading={reading}
      readAt={readAt}
      onRefresh={refresh}
    />
  );
  if (state.kind === "loading") return <RemoteShell bar={bar} error={null} />;
  if (state.kind === "error" || state.result.kind !== "issue") {
    const message =
      state.kind === "error"
        ? state.message
        : state.result.kind === "notConfigured"
          ? notSetUp(state.result)
          : state.result.kind === "unconfirmed"
            ? `confirm the site ${state.result.host} first`
            : state.result.kind === "failed"
              ? state.result.message
              : "";
    // The states the settings fix offer "Jira settings…".
    const fix =
      state.kind === "result" &&
      (state.result.kind === "notConfigured" ||
        state.result.kind === "unconfirmed" ||
        (state.result.kind === "failed" && settingsFix(state.result.error)));
    return (
      <RemoteShell
        bar={bar}
        error={`Could not read ${issueKey}: ${visible(message)}`}
        action={
          fix &&
          services.openSettings && (
            <Button
              // `detail` is 0 for Enter / Space: the focus moves to the Jira section.
              onClick={(e) => services.openSettings!(projectId, e.detail === 0)}
            >
              {JIRA_SETTINGS.label}
            </Button>
          )
        }
      />
    );
  }
  const issue = state.result.issue;
  // An issue on this site opens its document; anything else goes through `open_url`, which checks
  // it again.
  const openLink = (url: string): Promise<void> => {
    const key = openIssue ? issueKeyOfLink(url, issue.url) : null;
    if (key !== null) {
      openIssue!(key);
      return Promise.resolve();
    }
    return services.openUrl(url);
  };
  return (
    <div className="jira-issue" data-view-place="page" ref={scroll.ref} onScroll={scroll.onScroll}>
      {bar}
      {stale !== null && (
        <ErrorLine className="documents__note">Could not refresh: {visible(stale)}</ErrorLine>
      )}
      <div className="jira-issue__head">
        <h2 className="jira-issue__title">
          {issue.key} · {visible(issue.summary)}
        </h2>
        <span className={`jira__status jira__status--${categoryClass(issue.category)}`}>
          {visible(issue.status)}
        </span>{" "}
        <a
          href={issue.url}
          onClick={(e) => {
            e.preventDefault();
            openWith(services, issue.url, issue.key);
          }}
        >
          Open in browser
        </a>
        {services.copy && (
          <>
            {" "}
            <CopyMenu issue={issue} services={services} />
          </>
        )}
        {services.transitions && (
          <>
            {" "}
            <Button
              aria-haspopup="menu"
              aria-expanded={change.openFor === issue.key}
              onClick={(e) => change.toggle(issue, e.currentTarget)}
            >
              Change status…
            </Button>
          </>
        )}
        {change.menu}
      </div>
      <IssueDetails issue={issue} services={services} openIssue={openIssue} />
      {issue.description === "" ? (
        <p className="documents__note">No description</p>
      ) : (
        <RemoteText
          projectId={projectId}
          title={issue.key}
          text={issue.description}
          openUrl={openLink}
          notify={services.notify}
        />
      )}
      <JiraComments
        projectId={projectId}
        issue={issue}
        host={hostOf(issue.url)}
        services={services}
        openLink={openLink}
        changed={refresh}
        kept={kept}
      />
    </div>
  );
}

/** `<site>/browse/KEY` with the origin and path prefix of `issueUrl`; null for anything else. */
export function issueKeyOfLink(url: string, issueUrl: string): string | null {
  try {
    const link = new URL(url);
    const own = new URL(issueUrl);
    if (link.origin !== own.origin || link.username !== "" || link.password !== "") return null;
    const at = own.pathname.lastIndexOf("/browse/");
    if (at < 0) return null;
    const prefix = own.pathname.slice(0, at + "/browse/".length);
    if (!link.pathname.startsWith(prefix)) return null;
    const key = link.pathname.slice(prefix.length).replace(/\/$/, "");
    return validIssueKey(key) ? key : null;
  } catch {
    return null;
  }
}

function CopyMenu({ issue, services }: { issue: JiraIssueDetail; services: JiraIssueServices }) {
  const items = issueMenuItems(issue, services, () => issueMarkdown(issue)).filter(
    (i) => i.label !== "Open in browser",
  );
  return (
    <MenuButton menu={`Copy from ${issue.key}`} items={items}>
      Copy ▾
    </MenuButton>
  );
}

function IssueRefRow({
  issue,
  prefix,
  openIssue,
}: {
  issue: JiraIssueRef;
  prefix?: string;
  openIssue?(key: string): void;
}) {
  const text = `${issue.key}${issue.summary ? ` · ${visible(issue.summary)}` : ""}`;
  return (
    <li className="jira-issue__ref">
      {prefix && <span className="jira-issue__relation">{visible(prefix)} </span>}
      {openIssue ? (
        <button
          type="button"
          className="jira-issue__open"
          title={`Open ${issue.key}`}
          onClick={() => openIssue(issue.key)}
        >
          {text}
        </button>
      ) : (
        <span>{text}</span>
      )}
      {issue.status && (
        <>
          {" "}
          <span className={`jira__status jira__status--${categoryClass(issue.category)}`}>
            {visible(issue.status)}
          </span>
        </>
      )}
    </li>
  );
}

/** Only what Jira reported; times in the local form. */
function IssueDetails({
  issue,
  services,
  openIssue,
}: {
  issue: JiraIssueDetail;
  services: JiraIssueServices;
  openIssue?(key: string): void;
}) {
  const rows: [string, ReactNode][] = [];
  const text = (label: string, value: string) => {
    if (value) rows.push([label, visible(value)]);
  };
  text("Type", issue.issueType);
  text("Priority", issue.priority);
  rows.push(["Assignee", issue.assignee ? visible(issue.assignee) : "Unassigned"]);
  text("Reporter", issue.reporter);
  if (issue.labels.length > 0)
    rows.push([
      "Labels",
      <span key="labels" className="jira-issue__labels">
        {issue.labels.map((l, n) => (
          <span key={n} className="jira-issue__label">
            {visible(l)}
          </span>
        ))}
      </span>,
    ]);
  text("Due", issue.due);
  if (issue.created) rows.push(["Created", stampText(issue.created)]);
  if (issue.updated) rows.push(["Updated", stampText(issue.updated)]);
  const list = (items: ReactNode) => <ul className="jira-issue__refs">{items}</ul>;
  if (issue.parent)
    rows.push(["Parent", list(<IssueRefRow issue={issue.parent} openIssue={openIssue} />)]);
  if (issue.subtasks.length > 0)
    rows.push([
      "Subtasks",
      list(issue.subtasks.map((s) => <IssueRefRow key={s.key} issue={s} openIssue={openIssue} />)),
    ]);
  if (issue.links.length > 0)
    rows.push([
      "Links",
      list(
        issue.links.map((l, n) => (
          <IssueRefRow key={n} issue={l.issue} prefix={l.relation} openIssue={openIssue} />
        )),
      ),
    ]);
  if (issue.attachments.length > 0)
    rows.push([
      "Attachments",
      list(
        issue.attachments.map((a, n) => (
          <li key={n} className="jira-issue__ref">
            <span>{visible(a.name)}</span>
            {a.size > 0 && <span className="jira-issue__relation"> ({fileSize(a.size)})</span>}{" "}
            <button
              type="button"
              className="jira-issue__open"
              // Kodare never fetches an attachment: the browser shows it (on the issue page when
              // Jira gave no link on the site).
              aria-label={`Open ${visible(a.name)} in the browser`}
              onClick={() => openWith(services, a.url || issue.url, issue.key)}
            >
              Open in browser
            </button>
          </li>
        )),
      ),
    ]);
  return (
    <section className="jira-issue__details" aria-label="Details">
      <dl>
        {rows.map(([label, value]) => (
          <div key={label} className="jira-issue__detail">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** "Jira" when the link does not parse. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || "Jira";
  } catch {
    return "Jira";
  }
}

const notSetUp = (r: { refused: readonly unknown[] }): string =>
  r.refused.length > 0 ? "a Jira setting is not valid" : "Jira is not set up";

function commentOutcome(key: string, host: string, r: JiraCommentResult): PublishOutcome {
  switch (r.kind) {
    case "posted":
    case "foundAfterFailure":
      return { kind: "done", message: "Comment published" };
    case "unknown":
      return {
        kind: "unknown",
        message: `Result unknown — check ${key} on ${host} before posting again (${visible(r.message)}).`,
      };
    case "notConfigured":
      return {
        kind: "failed",
        message: `Not published: ${notSetUp(r)}`,
      };
    case "unconfirmed":
      return {
        kind: "failed",
        message: `Not published: confirm the site ${visible(r.host)} in Settings first`,
      };
    case "failed":
      return { kind: "failed", message: `Not published: ${visible(r.message)}` };
  }
}

/** Converted by the backend as posted comments are. */
function CommentPreview({
  projectId,
  issueKey,
  text,
  services,
}: {
  projectId: string;
  issueKey: string;
  text: string;
  services: JiraIssueServices;
}) {
  const { commentPreview } = services;
  const read = useRead(
    () => (commentPreview ? commentPreview(text) : Promise.resolve(null)),
    [commentPreview, text],
  );
  const markdown = read.data ?? null;
  const failed = read.failed ? toIpcError(read.error).message : null;
  if (!services.commentPreview || failed !== null)
    return (
      <pre className="reply__plain">
        {failed !== null && `(The preview could not be rendered: ${failed}.)\n`}
        {text}
      </pre>
    );
  if (markdown === null) return <Loading className="documents__note" />;
  return (
    <RemoteText
      projectId={projectId}
      title={`${issueKey} comment preview`}
      text={markdown}
      openUrl={services.openUrl}
      notify={services.notify}
      compact
    />
  );
}

/** `older` is oldest first; a comment with the same id is not repeated. */
function joinComments(older: JiraComment[], newest: JiraComment[]): JiraComment[] {
  const seen = new Set(newest.map((c) => c.id).filter((id) => id !== ""));
  return [...older.filter((c) => c.id === "" || !seen.has(c.id)), ...newest];
}

function JiraComments({
  projectId,
  issue,
  host,
  services,
  openLink,
  changed,
  kept,
}: {
  projectId: string;
  issue: JiraIssueDetail;
  host: string;
  services: JiraIssueServices;
  openLink(url: string): Promise<void>;
  changed(): void;
  /** Keeps the unpublished comment across tab switches. */
  kept: RemoteView;
}) {
  const issueKey = issue.key;
  // Loaded on request; a fresh read of the issue starts over.
  const [older, setOlder] = useState<{ from: JiraComment[]; list: JiraComment[]; more: boolean }>(
    () => ({ from: issue.comments, list: [], more: issue.moreComments }),
  );
  const current =
    older.from === issue.comments
      ? older
      : { from: issue.comments, list: [], more: issue.moreComments };
  const [loading, setLoading] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const comments = joinComments(current.list, issue.comments);
  const total = Math.max(issue.commentsTotal, comments.length);
  const loadOlder = () => {
    if (!services.comments || loading) return;
    setLoading(true);
    const from = issue.comments;
    services.comments(issueKey, comments.length, projectId).then(
      (r) => {
        setLoading(false);
        if (r.kind !== "comments") {
          const why =
            r.kind === "failed"
              ? visible(r.message)
              : r.kind === "notConfigured"
                ? "Jira is not set up"
                : `the Jira site ${visible(r.host)} is not confirmed`;
          services.notify(`Could not read older comments of ${issueKey}: ${why}`, "error");
          return;
        }
        setOlder((o) => {
          const base = o.from === from ? o.list : [];
          return { from, list: joinComments(r.page.comments, base), more: r.page.more };
        });
        // The button is gone after the last page: the focus goes to the heading instead of being
        // lost.
        if (!r.page.more)
          setTimeout(() => {
            const active = document.activeElement;
            if (active === null || active === document.body) heading.current?.focus();
          }, 0);
      },
      (e: unknown) => {
        setLoading(false);
        services.notify(
          `Could not read older comments of ${issueKey}: ${toIpcError(e).message}`,
          "error",
        );
      },
    );
  };
  const publish = async (body: string): Promise<PublishOutcome> => {
    if (!services.comment) return { kind: "failed", message: "Commenting is not available" };
    let r: JiraCommentResult;
    try {
      r = await services.comment(issueKey, body, projectId);
    } catch (e) {
      // The command fails before any request (settings, project): nothing was posted.
      return {
        kind: "failed",
        message: `Not published: ${toIpcError(e).message}`,
      };
    }
    if (r.kind === "posted" || r.kind === "foundAfterFailure") changed();
    return commentOutcome(issueKey, host, r);
  };
  return (
    <section className="pr__section" aria-label="Comments">
      <h3 ref={heading} tabIndex={-1}>
        Comments
        {issue.commentsFailed === null && <span className="activity__count"> {total}</span>}
      </h3>
      {issue.commentsFailed !== null && (
        <ErrorLine className="documents__note">
          Could not read the comments: {visible(issue.commentsFailed)}.
        </ErrorLine>
      )}
      {current.more && (
        <div className="documents__note">
          <p>
            Newest {comments.length} of {total}
          </p>
          {services.comments ? (
            <Button onClick={loadOlder} busy={loading}>
              {loading ? LOADING_TEXT : "Load older comments"}
            </Button>
          ) : (
            <a
              href={issue.url}
              onClick={(e) => {
                e.preventDefault();
                openWith(services, issue.url, issueKey);
              }}
            >
              All comments in the browser
            </a>
          )}
        </div>
      )}
      {comments.map((c, i) => (
        <CommentCard key={c.id || `n${i}`} author={c.author} time={c.created}>
          <RemoteText
            projectId={projectId}
            title={`${issueKey} comment`}
            text={c.body}
            openUrl={openLink}
            notify={services.notify}
            compact
          />
        </CommentCard>
      ))}
      {services.comment && (
        <ReplyBox
          label={`Comment on ${issueKey}`}
          placeholder="Write a comment…"
          host={host}
          preview={(t) => (
            <CommentPreview
              projectId={projectId}
              issueKey={issueKey}
              text={t}
              services={services}
            />
          )}
          onPublish={publish}
          kept={kept}
          box="comment"
        />
      )}
    </section>
  );
}
