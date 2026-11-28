// A Jira issue as a read-only document (REQ-JIRA-03, AC-M11-08, T-M11-04): key, summary, status, a link to the issue
// in the browser (opened by the system, REQ-SEC-06) and the description, converted from ADF in the backend to escaped
// Markdown and shown by the sanitized Markdown preview (no images or attachments are loaded). Refreshable. Read and
// commented on with the Jira site of the project the document belongs to (S-C3). A comment is previewed, then
// published with one POST (H5, T-SAFE-04).
import { useCallback, useEffect, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import type { JiraComment, JiraCommentResult, JiraIssueResult } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { categoryClass } from "../../widgets/jira/JiraWidget";
import { CommentCard, ReplyBox, type PublishOutcome } from "./CommentCard";
import { MarkdownPreview } from "./markdown/MarkdownPreview";
import { viewsOf } from "./viewState";
import { useTransitions, type TransitionServices } from "../../widgets/jira/useTransitions";

export interface JiraIssueServices extends Partial<TransitionServices> {
  /** The issue, read with project `projectId`'s Jira site (the document's project, S-C3). */
  issue(key: string, projectId: string): Promise<JiraIssueResult>;
  /** Calls `listener` with the key of an issue that changed status anywhere (the widget's menu, F-M11-R-03). */
  onChanged?(listener: (key: string) => void): () => void;
  openUrl(url: string): Promise<void>;
  notify(text: string): void;
  /** Posts a plain-text comment on the issue once (T-CHG-14, T-SAFE-04); without it no reply box is shown. */
  comment?(key: string, body: string, projectId: string): Promise<JiraCommentResult>;
  /** The comment as the issue will show it (escaped Markdown); without it the text is previewed as plain text. */
  commentPreview?(body: string): Promise<string>;
}

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "result"; result: JiraIssueResult };

const noImages = () => Promise.reject(new Error("images are not loaded from Jira descriptions"));

export function JiraIssueView({
  projectId,
  issueKey,
  services,
}: {
  projectId: string;
  issueKey: string;
  services?: JiraIssueServices;
}) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const heldKey = `view:jira:${issueKey}`;
  const [held, setHeld] = useState(() => viewsOf(projectId).heldPages.has(heldKey));
  const [reads, setReads] = useState(0);
  const refresh = useCallback(() => setReads((n) => n + 1), []);
  const change = useTransitions(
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
  useEffect(() => {
    if (!services || held) return;
    let live = true;
    services.issue(issueKey, projectId).then(
      (result) => live && setState({ kind: "result", result }),
      (e: unknown) => live && setState({ kind: "error", message: toIpcError(e).message }),
    );
    return () => {
      live = false;
    };
  }, [services, issueKey, projectId, reads, held]);
  // A status change made elsewhere (the widget) reloads this document.
  useEffect(
    () => services?.onChanged?.((key) => key === issueKey && refresh()),
    [services, issueKey, refresh],
  );
  if (!services) return <p className="documents__note">Jira is not available here.</p>;
  if (held)
    return (
      <div className="documents__note">
        <p>{issueKey} was open when this project was last closed. Load it from Jira?</p>
        <button
          type="button"
          onClick={() => {
            viewsOf(projectId).heldPages.delete(heldKey);
            setHeld(false);
          }}
        >
          Load issue
        </button>
      </div>
    );
  const bar = (
    <div className="agent-log__bar">
      <span className="agent-log__title">Jira issue {issueKey}</span>
      <button type="button" onClick={refresh}>
        Refresh
      </button>
    </div>
  );
  if (state.kind === "loading")
    return (
      <div className="agent-log">
        {bar}
        <p className="documents__note">Loading…</p>
      </div>
    );
  if (state.kind === "error" || state.result.kind !== "issue") {
    const message =
      state.kind === "error"
        ? state.message
        : state.result.kind === "notConfigured"
          ? `Jira is not configured: ${state.result.missing.join(", ")} (the Settings tab).`
          : state.result.kind === "unconfirmed"
            ? `the Jira site ${state.result.host} comes from this project's file; confirm it in the Settings tab first.`
            : state.result.kind === "failed"
              ? state.result.message
              : "";
    return (
      <div className="agent-log">
        {bar}
        <p className="documents__note" role="alert">
          Could not read {issueKey}: {visible(message)}
        </p>
      </div>
    );
  }
  const issue = state.result.issue;
  return (
    <div className="jira-issue">
      {bar}
      <div className="jira-issue__head">
        <h2 className="jira-issue__title">
          {issue.key}: {visible(issue.summary)}
        </h2>
        <span className={`jira__status jira__status--${categoryClass(issue.category)}`}>
          {visible(issue.status)}
        </span>{" "}
        <a
          href={issue.url}
          onClick={(e) => {
            e.preventDefault();
            services
              .openUrl(issue.url)
              .catch((err: unknown) =>
                services.notify(`Could not open ${issue.key}: ${toIpcError(err).message}`),
              );
          }}
        >
          Open in browser
        </a>
        {services.transitions && (
          <>
            {" "}
            <button
              type="button"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                change.open(issue.key, r.left, r.bottom);
              }}
            >
              Change status…
            </button>
          </>
        )}
        {change.menu}
      </div>
      {issue.description === "" ? (
        <p className="documents__note">No description.</p>
      ) : (
        <MarkdownPreview
          projectId={projectId}
          title={issue.key}
          path={null}
          text={issue.description}
          readImage={noImages}
          openUrl={services.openUrl}
          openDocument={() => undefined}
          notify={services.notify}
          scrollTop={0}
          onScroll={() => undefined}
        />
      )}
      <JiraComments
        projectId={projectId}
        issueKey={issue.key}
        host={hostOf(issue.url)}
        comments={issue.comments}
        more={issue.moreComments}
        services={services}
        changed={refresh}
      />
    </div>
  );
}

/** The Jira site's host name from an issue's browse link ("Jira" when it does not parse). */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || "Jira";
  } catch {
    return "Jira";
  }
}

/** What posting came to, in the reply box's words. */
export function commentOutcome(key: string, host: string, r: JiraCommentResult): PublishOutcome {
  switch (r.kind) {
    case "posted":
      return { kind: "done", message: `Comment published on ${key}.` };
    case "foundAfterFailure":
      return {
        kind: "done",
        message: `The request failed (${visible(r.message)}), but the comment is on ${key} now; it was not sent again.`,
      };
    case "unknown":
      return {
        kind: "unknown",
        message: `Result unknown — check ${key} on ${host} before posting again (${visible(r.message)}). The text is kept.`,
      };
    case "notConfigured":
      return {
        kind: "failed",
        message: `Not published: Jira is not configured (${r.missing.join(", ")}). The text is kept.`,
      };
    case "unconfirmed":
      return {
        kind: "failed",
        message: `Not published: the Jira site ${visible(r.host)} comes from this project's file; confirm it in the Settings tab first. The text is kept.`,
      };
    case "failed":
      return { kind: "failed", message: `Not published: ${visible(r.message)}. The text is kept.` };
  }
}

/** The comment as the issue will show it: converted by the backend as posted comments are, then rendered. */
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
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!services.commentPreview) return;
    let live = true;
    services.commentPreview(text).then(
      (md) => live && setMarkdown(md),
      (e: unknown) => live && setFailed(toIpcError(e).message),
    );
    return () => {
      live = false;
    };
  }, [services, text]);
  if (!services.commentPreview || failed !== null)
    return (
      <pre className="reply__plain">
        {failed !== null && `(The preview could not be rendered: ${failed}.)\n`}
        {text}
      </pre>
    );
  if (markdown === null) return <p className="documents__note">Rendering the preview…</p>;
  return (
    <MarkdownPreview
      projectId={projectId}
      title={`${issueKey} comment preview`}
      path={null}
      text={markdown}
      readImage={noImages}
      openUrl={services.openUrl}
      openDocument={() => undefined}
      notify={services.notify}
      scrollTop={0}
      onScroll={() => undefined}
      compact
    />
  );
}

/** The issue's comments at the bottom (T-CHG-14), and a box that posts a new one on Jira after its preview. */
function JiraComments({
  projectId,
  issueKey,
  host,
  comments,
  more,
  services,
  changed,
}: {
  projectId: string;
  issueKey: string;
  host: string;
  comments: JiraComment[];
  more: boolean;
  services: JiraIssueServices;
  changed(): void;
}) {
  const [text, setText] = useState("");
  const publish = async (body: string): Promise<PublishOutcome> => {
    if (!services.comment) return { kind: "failed", message: "Commenting is not available." };
    let r: JiraCommentResult;
    try {
      r = await services.comment(issueKey, body, projectId);
    } catch (e) {
      // The command fails before any request (settings, project): nothing was posted.
      return {
        kind: "failed",
        message: `Not published: ${toIpcError(e).message}. The text is kept.`,
      };
    }
    if (r.kind === "posted" || r.kind === "foundAfterFailure") changed();
    return commentOutcome(issueKey, host, r);
  };
  return (
    <section className="pr__section" aria-label="Comments">
      <h3>
        Comments <span className="activity__count">{comments.length}</span>
      </h3>
      {more && <p className="documents__note">Showing the newest {comments.length} comments.</p>}
      {comments.length === 0 && <p className="documents__note">No comments.</p>}
      {comments.map((c, i) => (
        <CommentCard key={i} author={c.author} time={c.created}>
          <MarkdownPreview
            projectId={projectId}
            title={`${issueKey} comment`}
            path={null}
            text={c.body}
            readImage={noImages}
            openUrl={services.openUrl}
            openDocument={() => undefined}
            notify={services.notify}
            scrollTop={0}
            onScroll={() => undefined}
            compact
          />
        </CommentCard>
      ))}
      {services.comment && (
        <ReplyBox
          label={`Comment on ${issueKey}`}
          placeholder="Write a comment…"
          value={text}
          onChange={setText}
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
        />
      )}
    </section>
  );
}
