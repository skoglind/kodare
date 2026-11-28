// A GitHub pull request as a document (T-CHG-13, D-098): title, state, branches, a link to it on github.com and how
// to clone its repository; the description, the reviews, the conversation and every review thread. A thread names its
// file and line: in a project whose remote is the pull request's repository the file opens at that line, else (and
// always on request) the thread's diff hunk is shown. Under each thread a reply can be posted and the thread resolved
// or unresolved — actions on GitHub as the user (T-SAFE-04): a reply is previewed, then published with one `gh`
// run; Resolve asks for a confirmation first; Ctrl+Enter only previews; a failed post keeps the text; after an unclear
// failure the backend reads the thread again, and "result unknown" is said when it cannot tell.
//
// GitHub's lists are fetched once, the first 100 of each (S-F1); when there are more, the document says "showing N
// of M" and points to GitHub for the rest (no paging in Kodare).
//
// Everything from GitHub is data: Markdown goes through the sanitized preview (no images loaded), other text through
// `visible()`. A tab restored at start waits for a click before GitHub is asked (as Jira issues do).
import { useCallback, useEffect, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import type {
  GithubWrite,
  PrComment,
  PrThread,
  PullRequest,
  PullRequestResult,
} from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { CommentCard, ReplyBox, type PublishOutcome } from "./CommentCard";
import { lineClass } from "./DiffView";
import { MarkdownPreview } from "./markdown/MarkdownPreview";
import { viewsOf } from "./viewState";

export interface PullRequestServices {
  pr(projectId: string, repo: string, number: number): Promise<PullRequestResult>;
  /** One `gh` run each, never repeated (T-SAFE-04). */
  reply(thread: string, body: string): Promise<GithubWrite>;
  resolve(thread: string, resolved: boolean): Promise<GithubWrite>;
  openUrl(url: string): Promise<void>;
  copy(text: string): Promise<void>;
  notify(text: string): void;
}

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "result"; result: PullRequestResult };

const noImages = () => Promise.reject(new Error("images are not loaded from GitHub text"));

/** "Showing the first 100 of 240 reviews." when GitHub has more than were fetched (S-F1), else null. */
export function partial(shown: number, total: number, what: string): string | null {
  return total > shown
    ? `Showing the first ${shown} of ${total} ${what}; open on GitHub for the rest.`
    : null;
}

/** What a write came to, in the reply box's words. */
export function writeOutcome(what: string, r: GithubWrite): PublishOutcome {
  switch (r.kind) {
    case "done":
      return { kind: "done", message: `${what}: done.` };
    case "foundAfterFailure":
      return {
        kind: "done",
        message: `${what}: gh did not answer clearly (${visible(r.message)}), but GitHub shows it done; it was not sent again.`,
      };
    case "unknown":
      return {
        kind: "unknown",
        message: `${what}: result unknown — check the thread on GitHub before trying again (${visible(r.message)}).`,
      };
    case "failed":
      return { kind: "failed", message: `${what}: not done — ${visible(r.message)}.` };
  }
}

/** "CHANGES_REQUESTED" → "changes requested". */
const words = (s: string) => visible(s.toLowerCase().replace(/_/g, " "));

export function PullRequestView({
  projectId,
  repo,
  number,
  services,
  openFile,
}: {
  projectId: string;
  repo: string;
  number: number;
  services?: PullRequestServices;
  /** Opens a project file at a line (1-based). */
  openFile(path: string, line: number | null): void;
}) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const heldKey = `view:github:${repo}#${number}`;
  const [held, setHeld] = useState(() => viewsOf(projectId).heldPages.has(heldKey));
  const [reads, setReads] = useState(0);
  const refresh = useCallback(() => setReads((n) => n + 1), []);
  useEffect(() => {
    if (!services || held) return;
    let live = true;
    services.pr(projectId, repo, number).then(
      (result) => live && setState({ kind: "result", result }),
      (e: unknown) => live && setState({ kind: "error", message: toIpcError(e).message }),
    );
    return () => {
      live = false;
    };
  }, [services, projectId, repo, number, reads, held]);

  const name = `${repo}#${number}`;
  if (!services) return <p className="documents__note">GitHub is not available here.</p>;
  if (held)
    return (
      <div className="documents__note">
        <p>{visible(name)} was open when this project was last closed. Load it from GitHub?</p>
        <button
          type="button"
          onClick={() => {
            viewsOf(projectId).heldPages.delete(heldKey);
            setHeld(false);
          }}
        >
          Load pull request
        </button>
      </div>
    );
  const bar = (
    <div className="agent-log__bar">
      <span className="agent-log__title">Pull request {visible(name)}</span>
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
  if (state.kind === "error" || state.result.kind !== "pullRequest") {
    const message =
      state.kind === "error"
        ? state.message
        : state.result.kind === "ghMissing"
          ? "the GitHub CLI (gh) was not found on PATH"
          : state.result.kind === "notLoggedIn"
            ? "gh is not logged in (run gh auth login)"
            : "no such pull request, or no access to it";
    return (
      <div className="agent-log">
        {bar}
        <p className="documents__note" role="alert">
          Could not read {visible(name)}: {visible(message)}
        </p>
      </div>
    );
  }
  return (
    <div className="pr">
      {bar}
      <PullRequestBody
        projectId={projectId}
        pr={state.result}
        services={services}
        openFile={openFile}
        changed={refresh}
      />
    </div>
  );
}

function PullRequestBody({
  projectId,
  pr,
  services,
  openFile,
  changed,
}: {
  projectId: string;
  pr: PullRequest;
  services: PullRequestServices;
  openFile(path: string, line: number | null): void;
  changed(): void;
}) {
  const open = (url: string | null) => {
    if (url)
      services
        .openUrl(url)
        .catch((e: unknown) =>
          services.notify(`Could not open the page: ${toIpcError(e).message}`),
        );
  };
  const copy = (text: string, what: string) =>
    services
      .copy(text)
      .then(() => services.notify(`Copied ${what}.`))
      .catch((e: unknown) => services.notify(`Could not copy: ${toIpcError(e).message}`));
  const markdown = (text: string, title: string) => (
    <MarkdownPreview
      projectId={projectId}
      title={title}
      path={null}
      text={text}
      readImage={noImages}
      openUrl={services.openUrl}
      openDocument={() => undefined}
      notify={services.notify}
      scrollTop={0}
      onScroll={() => undefined}
      compact
    />
  );
  const open_ = pr.threads.filter((t) => !t.resolved).length;
  const note = (text: string | null) => text && <p className="documents__note">{text}</p>;
  return (
    <>
      <div className="pr__head">
        <h2 className="pr__title">
          {visible(pr.title)} <span className="pr__number">#{pr.number}</span>
        </h2>
        <p className="pr__meta">
          <span className={`pr__state pr__state--${pr.draft ? "draft" : words(pr.state)}`}>
            {pr.draft ? "draft" : words(pr.state)}
          </span>{" "}
          {visible(pr.author)} wants to merge <code>{visible(pr.headRef)}</code> into{" "}
          <code>{visible(pr.baseRef)}</code> in {visible(pr.repo)}
        </p>
        <p className="pr__actions">
          {pr.url && (
            <a
              href={pr.url}
              onClick={(e) => {
                e.preventDefault();
                open(pr.url);
              }}
            >
              Open on GitHub
            </a>
          )}{" "}
          <button
            type="button"
            title={`gh repo clone ${pr.repo}`}
            onClick={() => copy(`gh repo clone ${pr.repo}`, "the clone command")}
          >
            Copy clone command
          </button>{" "}
          <button
            type="button"
            title={pr.cloneUrl}
            onClick={() => copy(pr.cloneUrl, "the HTTPS URL")}
          >
            Copy HTTPS URL
          </button>{" "}
          <button type="button" title={pr.sshUrl} onClick={() => copy(pr.sshUrl, "the SSH URL")}>
            Copy SSH URL
          </button>
        </p>
      </div>
      <section className="pr__section" aria-label="Description">
        <h3>Description</h3>
        {pr.body.trim() === "" ? (
          <p className="documents__note">No description.</p>
        ) : (
          markdown(pr.body, `${pr.repo}#${pr.number}`)
        )}
      </section>
      {pr.reviews.length > 0 && (
        <section className="pr__section" aria-label="Reviews">
          <h3>Reviews</h3>
          {note(partial(pr.reviews.length, pr.totalReviews, "reviews"))}
          {pr.reviews.map((r, i) => (
            <CommentCard
              key={i}
              author={r.author}
              time={r.submittedAt}
              badge={
                <span className={`pr__verdict pr__verdict--${r.state.toLowerCase()}`}>
                  {words(r.state)}
                </span>
              }
            >
              {r.body.trim() !== "" && markdown(r.body, "Review")}
            </CommentCard>
          ))}
        </section>
      )}
      <section className="pr__section" aria-label="Review comments">
        <h3>
          Review comments{" "}
          <span className="activity__count">
            {open_} open / {pr.threads.length}
            {pr.totalThreads > pr.threads.length && ` of ${pr.totalThreads}`}
          </span>
        </h3>
        {note(partial(pr.threads.length, pr.totalThreads, "threads"))}
        {pr.threads.length === 0 && <p className="documents__note">No review comments.</p>}
        {pr.threads.map((t) => (
          <ThreadView
            key={t.id}
            thread={t}
            inProject={pr.inProject}
            services={services}
            openFile={openFile}
            changed={changed}
            markdown={markdown}
          />
        ))}
      </section>
      {pr.comments.length > 0 && (
        <section className="pr__section" aria-label="Conversation">
          <h3>Conversation</h3>
          {note(partial(pr.comments.length, pr.totalComments, "comments"))}
          {pr.comments.map((c, i) => (
            <CommentView key={i} comment={c} markdown={markdown} />
          ))}
        </section>
      )}
    </>
  );
}

function CommentView({
  comment,
  markdown,
  flat,
}: {
  comment: PrComment;
  markdown(text: string, title: string): React.ReactNode;
  flat?: boolean;
}) {
  return (
    <CommentCard author={comment.author} time={comment.createdAt} flat={flat}>
      {markdown(comment.body, "Comment")}
    </CommentCard>
  );
}

/** A diff hunk with its added and removed lines marked (the Diff view's colours). */
export function DiffHunk({ hunk }: { hunk: string }) {
  return (
    <pre className="diff__text pr__hunk" aria-label="Diff">
      {hunk.split("\n").map((line, i) => (
        <span key={i} className={lineClass(line)}>
          {visible(line)}
        </span>
      ))}
    </pre>
  );
}

function ThreadView({
  thread,
  inProject,
  services,
  openFile,
  changed,
  markdown,
}: {
  thread: PrThread;
  inProject: boolean;
  services: PullRequestServices;
  openFile(path: string, line: number | null): void;
  changed(): void;
  markdown(text: string, title: string): React.ReactNode;
}) {
  const [showDiff, setShowDiff] = useState(!inProject);
  const [reply, setReply] = useState("");
  // Resolve / Unresolve asks first; one `gh` run per confirmation (T-SAFE-04).
  const [confirming, setConfirming] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [resolveStatus, setResolveStatus] = useState<PublishOutcome | null>(null);
  const where = `${visible(thread.path)}${thread.line !== null ? `:${thread.line}` : ""}`;
  const resolveWord = thread.resolved ? "Unresolve" : "Resolve";
  const publishReply = async (body: string): Promise<PublishOutcome> => {
    let r: GithubWrite;
    try {
      r = await services.reply(thread.id, body);
    } catch (e) {
      r = { kind: "unknown", message: toIpcError(e).message };
    }
    if (r.kind === "done" || r.kind === "foundAfterFailure") changed();
    return writeOutcome("Reply", r);
  };
  const resolve = () => {
    if (resolving) return;
    setResolving(true);
    setConfirming(false);
    services
      .resolve(thread.id, !thread.resolved)
      .catch((e: unknown): GithubWrite => ({ kind: "unknown", message: toIpcError(e).message }))
      .then((r) => {
        setResolveStatus(writeOutcome(resolveWord, r));
        if (r.kind === "done" || r.kind === "foundAfterFailure") changed();
      })
      .finally(() => setResolving(false));
  };
  return (
    <div className={`pr__thread${thread.resolved ? " pr__thread--resolved" : ""}`}>
      <div className="pr__where">
        {inProject ? (
          <button
            type="button"
            className="pr__file"
            title="Open the file in the project at this line"
            onClick={() => openFile(thread.path, thread.line)}
          >
            {where}
          </button>
        ) : (
          <code className="pr__file pr__file--plain">{where}</code>
        )}
        {thread.outdated && <span className="pr__tag">outdated</span>}
        {thread.resolved && <span className="pr__tag pr__tag--resolved">resolved</span>}
        <span className="pr__spacer" />
        {thread.diffHunk !== "" && (
          <button
            type="button"
            className="pr__toggle"
            aria-expanded={showDiff}
            onClick={() => setShowDiff(!showDiff)}
          >
            {showDiff ? "Hide diff" : "Show diff"}
          </button>
        )}
      </div>
      {showDiff && thread.diffHunk !== "" && <DiffHunk hunk={thread.diffHunk} />}
      {thread.comments.map((c, i) => (
        <CommentView key={i} comment={c} markdown={markdown} flat />
      ))}
      {partial(thread.comments.length, thread.totalComments, "comments") && (
        <p className="documents__note">
          {partial(thread.comments.length, thread.totalComments, "comments")}
        </p>
      )}
      {confirming && (
        <DialogCard
          className="reply__confirm"
          label={`${resolveWord} the thread`}
          title={`${resolveWord} this thread on github.com as you?`}
          onEscape={() => setConfirming(false)}
          actions={
            <>
              <DialogButton kind="accent" onClick={resolve}>
                {resolveWord} on github.com
              </DialogButton>
              {/* The safe answer has the focus (the button that asked is disabled meanwhile). */}
              <DialogButton autoFocus onClick={() => setConfirming(false)}>
                Cancel
              </DialogButton>
            </>
          }
        />
      )}
      {resolveStatus && (
        <p
          className={`reply__status reply__status--${resolveStatus.kind}`}
          role={resolveStatus.kind === "done" ? "status" : "alert"}
        >
          {resolveStatus.message}
        </p>
      )}
      <ReplyBox
        label={`Reply to the thread on ${thread.path}`}
        placeholder="Reply…"
        value={reply}
        onChange={setReply}
        host="github.com"
        preview={(t) => markdown(t, "Reply preview")}
        onPublish={publishReply}
        extra={
          <button
            type="button"
            disabled={resolving || confirming}
            title={`Asks before it ${thread.resolved ? "unresolves" : "resolves"} the thread on GitHub`}
            onClick={() => {
              setResolveStatus(null);
              setConfirming(true);
            }}
          >
            {resolving ? `${resolveWord}: working…` : `${resolveWord}…`}
          </button>
        }
      />
    </div>
  );
}
