// A Jira issue as a read-only document (REQ-JIRA-03, AC-M11-08, T-M11-04): key, summary, status, a link to the issue
// in the browser (opened by the system, REQ-SEC-06) and the description, converted from ADF in the backend to escaped
// Markdown and shown by the sanitized Markdown preview (no images or attachments are loaded). Refreshable. Read and
// commented on with the Jira site of the project the document belongs to (S-C3). A comment is previewed, then
// published with one POST (H5, T-SAFE-04).
// T-INV-38 (WA-23, WA-29): Refresh says "Refreshing…" while it reads and the bar says when the issue was read; the tab
// is titled "ABC-123 · Summary" once read; not set up, a site to confirm and a refused token offer "Open Jira settings".
// T-INV-41 (WA-24, WA-27, WA-40, WA-41): a Details block (type, priority, people, labels, dates; the parent, subtasks
// and linked issues as buttons that open their document; attachment names, opened in the browser only); "Copy ▾"
// (key, link, branch name, the issue as Markdown); the newest comments really the newest, with "Load older comments";
// a link in the text to an issue on the same site opens its document, any other through `open_url` (the document-link
// gate). Everything Jira sends is untrusted: plain fields through `visible()`, rich text as escaped Markdown in the
// sanitized preview. Only "Publish" writes to Jira, once.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toIpcError } from "../../ipc/errors";
import type {
  JiraComment,
  JiraCommentResult,
  JiraCommentsResult,
  JiraIssueDetail,
  JiraIssueRef,
  JiraIssueResult,
} from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { categoryClass } from "../../widgets/jira/JiraWidget";
import { issueMarkdown, issueMenuItems, openWith } from "../../widgets/jira/issueActions";
import { validIssueKey } from "../../state/documents";
import { ContextMenu } from "../ContextMenu";
import { CommentCard, ReplyBox, when, type PublishOutcome } from "./CommentCard";
import { MarkdownPreview } from "./markdown/MarkdownPreview";
import { remoteView, viewsOf, type RemoteView } from "./viewState";
import { useKeptDraft, useKeptScroll } from "./keptRemote";
import { useTransitions, type TransitionServices } from "../../widgets/jira/useTransitions";
import type { NoticeLevel } from "../../state/notices";
import { setRemoteTitle } from "../../state/remoteTitles";
import { JIRA_SETTINGS, notSetUpText, settingsFix } from "../../widgets/jira/setup";
import { RemoteBar } from "./RemoteBar";

export interface JiraIssueServices extends Partial<TransitionServices> {
  /** The issue, read with project `projectId`'s Jira site (the document's project, S-C3). */
  issue(key: string, projectId: string): Promise<JiraIssueResult>;
  /** Calls `listener` with the key of an issue that changed status anywhere (the widget's menu, F-M11-R-03). */
  onChanged?(listener: (key: string) => void): () => void;
  openUrl(url: string): Promise<void>;
  notify(text: string, level?: NoticeLevel): void;
  /** Posts a plain-text comment on the issue once (T-CHG-14, T-SAFE-04); without it no reply box is shown. */
  comment?(key: string, body: string, projectId: string): Promise<JiraCommentResult>;
  /** The comment as the issue will show it (escaped Markdown); without it the text is previewed as plain text. */
  commentPreview?(body: string): Promise<string>;
  /** A page of the issue's comments counted from the newest, `startAt` in ("Load older comments", T-INV-41); a read.
   * Without it, no button. */
  comments?(key: string, startAt: number, projectId: string): Promise<JiraCommentsResult>;
  /** Puts text on the clipboard ("Copy ▾", T-INV-41); without it, no copy menu. */
  copy?(text: string): Promise<void>;
  /** Opens Settings › Project › Jira of project `projectId` (not set up, a refused token; T-INV-38, WA-29);
   * `keyboard`: the focus moves to the section. */
  openSettings?(projectId: string, keyboard: boolean): void;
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
  openIssue,
}: {
  projectId: string;
  issueKey: string;
  services?: JiraIssueServices;
  /** Opens another issue's document (the parent, a subtask, a linked issue, a link in the text; T-INV-41). */
  openIssue?(key: string): void;
}) {
  const heldKey = `view:jira:${issueKey}`;
  // The last result is shown at once after a tab switch and refreshed in the background (T-INV-06, WA-15).
  const kept = remoteView(projectId, heldKey);
  const [state, setState] = useState<State>(() =>
    kept.result ? { kind: "result", result: kept.result as JiraIssueResult } : { kind: "loading" },
  );
  // A refresh that failed while a result is shown: the result stays, with this note.
  const [stale, setStale] = useState<string | null>(null);
  const [held, setHeld] = useState(() => viewsOf(projectId).heldPages.has(heldKey));
  const [reads, setReads] = useState(0);
  // The read that last ended: while it is not `reads`, Refresh says "Refreshing…" (T-INV-38, WA-23).
  const [ended, setEnded] = useState(-1);
  const [readAt, setReadAt] = useState<number | null>(() => kept.readAt ?? null);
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
    const read = reads;
    services.issue(issueKey, projectId).then(
      (result) => {
        if (!live) return;
        kept.result = result;
        kept.readAt = Date.now();
        // The tab says "ABC-123 · Summary" once the summary is known (WA-23).
        if (result.kind === "issue")
          setRemoteTitle(projectId, `jira:${issueKey}`, visible(result.issue.summary));
        setReadAt(kept.readAt);
        setEnded(read);
        setStale(null);
        setState({ kind: "result", result });
      },
      (e: unknown) => {
        if (!live) return;
        const message = toIpcError(e).message;
        setEnded(read);
        if (kept.result) setStale(message);
        else setState({ kind: "error", message });
      },
    );
    return () => {
      live = false;
    };
  }, [services, issueKey, projectId, reads, held, kept]);
  const scroll = useKeptScroll(kept, state.kind === "result");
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
    <RemoteBar
      title={`Jira issue ${issueKey}`}
      reading={ended !== reads}
      readAt={readAt}
      onRefresh={refresh}
    />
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
          ? `Jira is not set up for this project: ${notSetUpText(state.result)} (Settings › Jira).`
          : state.result.kind === "unconfirmed"
            ? `the Jira site ${state.result.host} comes from this project's file; confirm it in Settings › Jira first.`
            : state.result.kind === "failed"
              ? state.result.message
              : "";
    // The states the settings fix offer "Open Jira settings" (T-INV-38, WA-29).
    const fix =
      state.kind === "result" &&
      (state.result.kind === "notConfigured" ||
        state.result.kind === "unconfirmed" ||
        (state.result.kind === "failed" && settingsFix(state.result.error)));
    return (
      <div className="agent-log">
        {bar}
        <div className="documents__note">
          <p role="alert">
            Could not read {issueKey}: {visible(message)}
          </p>
          {fix && services.openSettings && (
            <button
              type="button"
              // `detail` is 0 for Enter / Space: the focus moves to the Jira section.
              onClick={(e) => services.openSettings!(projectId, e.detail === 0)}
            >
              {JIRA_SETTINGS.label}
            </button>
          )}
        </div>
      </div>
    );
  }
  const issue = state.result.issue;
  // A link in the description or a comment: an issue on this site opens its document; anything else goes to the
  // system through `open_url`, which checks it again (the document-link gate).
  const openLink = (url: string): Promise<void> => {
    const key = openIssue ? issueKeyOfLink(url, issue.url) : null;
    if (key !== null) {
      openIssue!(key);
      return Promise.resolve();
    }
    return services.openUrl(url);
  };
  return (
    <div className="jira-issue" ref={scroll.ref} onScroll={scroll.onScroll}>
      {bar}
      {stale !== null && (
        <p className="documents__note" role="alert">
          Could not refresh {issueKey}: {visible(stale)}. Showing what was read before.
        </p>
      )}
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
            <button
              type="button"
              aria-haspopup="menu"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                change.open(issue, r.left, r.bottom, e.currentTarget);
              }}
            >
              Change status…
            </button>
          </>
        )}
        {change.menu}
      </div>
      <IssueDetails issue={issue} services={services} openIssue={openIssue} />
      {issue.description === "" ? (
        <p className="documents__note">No description.</p>
      ) : (
        <MarkdownPreview
          projectId={projectId}
          title={issue.key}
          path={null}
          text={issue.description}
          readImage={noImages}
          openUrl={openLink}
          openDocument={() => undefined}
          notify={services.notify}
          scrollTop={0}
          onScroll={() => undefined}
          diagrams={false}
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

/** The issue key a link points to when it is `<site>/browse/KEY` on the site of `issueUrl` (same origin and path
 * prefix); null for anything else. */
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

/** "1.2 MB", "340 KB", "12 bytes". */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** "Copy ▾": the key, the link, a branch name or the issue as Markdown (T-INV-41, WA-27). When the menu closes, the
 * focus goes back to the button if it was lost (T-UX-01). */
function CopyMenu({ issue, services }: { issue: JiraIssueDetail; services: JiraIssueServices }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = issueMenuItems(issue, services, () => issueMarkdown(issue)).filter(
    (i) => i.label !== "Open in browser",
  );
  const close = () => {
    setAt(null);
    setTimeout(() => {
      const active = document.activeElement;
      if (button.current?.isConnected && (active === null || active === document.body))
        button.current.focus();
    }, 0);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={at !== null}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom });
        }}
      >
        Copy ▾
      </button>
      {at && (
        <ContextMenu
          x={at.x}
          y={at.y}
          items={items}
          label={`Copy from ${issue.key}`}
          onClose={close}
        />
      )}
    </>
  );
}

/** Another issue as a row: its key and summary as a button that opens its document, and its status. */
function IssueRefRow({
  issue,
  prefix,
  openIssue,
}: {
  issue: JiraIssueRef;
  prefix?: string;
  openIssue?(key: string): void;
}) {
  const text = `${issue.key}${issue.summary ? `: ${visible(issue.summary)}` : ""}`;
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

/** The issue's details (T-INV-41, WA-24): only what Jira reported; times in the local form (D-227). */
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
      <span className="jira-issue__labels">
        {issue.labels.map((l, n) => (
          <span key={n} className="jira-issue__label">
            {visible(l)}
          </span>
        ))}
      </span>,
    ]);
  text("Due", issue.due);
  if (issue.created) rows.push(["Created", when(issue.created)]);
  if (issue.updated) rows.push(["Updated", when(issue.updated)]);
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
            {a.size > 0 && <span className="jira-issue__relation"> ({sizeText(a.size)})</span>}{" "}
            <button
              type="button"
              className="jira-issue__open"
              // Kodare never fetches an attachment: the browser shows it (on the issue page when Jira gave no link
              // on the site).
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
        message: `Not published: Jira is not set up; ${visible(notSetUpText(r))}. The text is kept.`,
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
      diagrams={false}
    />
  );
}

/** `older` comments (read later, oldest first) before `newest`, without repeating one with the same id. */
export function joinComments(older: JiraComment[], newest: JiraComment[]): JiraComment[] {
  const seen = new Set(newest.map((c) => c.id).filter((id) => id !== ""));
  return [...older.filter((c) => c.id === "" || !seen.has(c.id)), ...newest];
}

/** The issue's comments at the bottom (T-CHG-14), the newest first read (WA-40), older ones on request, and a box that
 * posts a new one on Jira after its preview. */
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
  /** Where the unpublished comment is kept across tab switches. */
  kept: RemoteView;
}) {
  const issueKey = issue.key;
  const [text, setText] = useKeptDraft(kept, "comment");
  // Older comments loaded on request; a fresh read of the issue starts over.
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
          services.notify(`Could not read older comments of ${issueKey}: ${why}.`, "error");
          return;
        }
        setOlder((o) => {
          const base = o.from === from ? o.list : [];
          return { from, list: joinComments(r.page.comments, base), more: r.page.more };
        });
        // The button is gone after the last page: the focus goes to the heading instead of being lost (T-UX-01).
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
      <h3 ref={heading} tabIndex={-1}>
        Comments <span className="activity__count">{total}</span>
      </h3>
      {issue.commentsFailed !== null && (
        <p className="documents__note" role="alert">
          Could not read the comments: {visible(issue.commentsFailed)}.
        </p>
      )}
      {current.more && (
        <div className="documents__note">
          <p>
            Showing the newest {comments.length} of {total} comments.
          </p>
          {services.comments ? (
            <button type="button" onClick={loadOlder} disabled={loading} aria-busy={loading}>
              {loading ? "Loading older comments…" : "Load older comments"}
            </button>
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
      {comments.length === 0 && issue.commentsFailed === null && (
        <p className="documents__note">No comments.</p>
      )}
      {comments.map((c, i) => (
        <CommentCard key={c.id || `n${i}`} author={c.author} time={c.created}>
          <MarkdownPreview
            projectId={projectId}
            title={`${issueKey} comment`}
            path={null}
            text={c.body}
            readImage={noImages}
            openUrl={openLink}
            openDocument={() => undefined}
            notify={services.notify}
            scrollTop={0}
            onScroll={() => undefined}
            compact
            diagrams={false}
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
