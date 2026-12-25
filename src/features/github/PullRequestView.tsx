// Posting on GitHub is previewed or confirmed first, then one `gh` run, never repeated; Kodare
// never runs the checkout. Everything from GitHub is data: Markdown goes through the sanitized
// preview (no images), other text through `visible()`. Lists are fetched once, the first 100 of
// each.
import { useCallback, useState } from "react";
import { Button } from "../../ui/common/Button";
import { toIpcError } from "../../ipc/errors";
import type {
  GithubWrite,
  PrCheck,
  PrCheckState,
  PrChecks,
  PrComment,
  PrFile,
  PrThread,
  PullRequest,
  PullRequestResult,
} from "../../ipc/types";
import { ChangedFiles } from "../../ui/documents/ChangedFiles";
import { FILE_CODES } from "../../ui/documents/viewTexts";
import { visible } from "../../text/visible";
import { copyWithNotice, openWithNotice } from "../../ui/notify";
import { ConfirmCard } from "../../ui/common/DialogCard";
import {
  CommentCard,
  RemoteText,
  ReplyBox,
  type PublishOutcome,
} from "../../ui/documents/CommentCard";
import { lineClasses } from "../../ui/documents/DiffView";
import type { RemoteView } from "../../state/viewState";
import { useRemoteDocument } from "../../ui/documents/keptRemote";
import type { NoticeLevel } from "../../state/notices";
import { githubPrView } from "../../state/documents";
import { setRemoteTitle } from "../../state/remoteTitles";
import { RemoteBar, RemoteShell } from "../../ui/documents/RemoteBar";
import { useViewFocus } from "../../ui/documents/viewFocus";
import { ErrorLine } from "../../ui/common/loadStates";

export interface PullRequestServices {
  pr(projectId: string, repo: string, number: number): Promise<PullRequestResult>;
  /** One `gh` run each, never repeated. */
  reply(thread: string, body: string): Promise<GithubWrite>;
  resolve(thread: string, resolved: boolean): Promise<GithubWrite>;
  /** `subject` is the pull request's node id. */
  comment(subject: string, body: string): Promise<GithubWrite>;
  openUrl(url: string): Promise<void>;
  copy(text: string): Promise<void>;
  notify(text: string, level?: NoticeLevel): void;
}

/** "First 100 of 240 reviews" when GitHub has more than were fetched, else null. */
export function partial(shown: number, total: number, what: string): string | null {
  return total > shown ? `First ${shown} of ${total} ${what}` : null;
}

/** `place` is where to look on GitHub after an unclear end. */
function writeOutcome(what: string, r: GithubWrite, place = "the thread"): PublishOutcome {
  switch (r.kind) {
    case "done":
    case "foundAfterFailure":
      return { kind: "done", message: `${what}: done` };
    case "unknown":
      return {
        kind: "unknown",
        message: `${what}: result unknown — check ${place} on GitHub before trying again (${visible(r.message)}).`,
      };
    case "failed":
      return { kind: "failed", message: `${what}: not done — ${visible(r.message)}.` };
  }
}

/** "CHANGES_REQUESTED" → "changes requested" */
const words = (s: string) => visible(s.toLowerCase().replace(/_/g, " "));

/** GitHub's known values, else "unknown": a server value never adds classes. */
function stateClass(state: string, draft: boolean): string {
  if (draft) return "draft";
  const s = state.toLowerCase();
  return s === "open" || s === "closed" || s === "merged" ? s : "unknown";
}

/** As `stateClass`. */
function verdictClass(state: string): string {
  const s = state.toLowerCase();
  return s === "approved" ||
    s === "changes_requested" ||
    s === "commented" ||
    s === "dismissed" ||
    s === "pending"
    ? s
    : "unknown";
}

/** What needs a look first. */
const CHECK_ORDER: readonly PrCheckState[] = ["failed", "running", "unknown", "skipped", "passed"];

/** The known states only (as `stateClass`). */
function checkClass(state: string): PrCheckState {
  return (CHECK_ORDER as readonly string[]).includes(state) ? (state as PrCheckState) : "unknown";
}

/** By name within one state. */
function orderChecks(checks: readonly PrCheck[]): PrCheck[] {
  const rank = (c: PrCheck) => CHECK_ORDER.indexOf(checkClass(c.state));
  return [...checks].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/**
 * "2 failed, 1 running, 10 passed" (states with none left out); "no checks" when there are none.
 */
function checksSummary(checks: PrChecks | null): string {
  if (checks === null || checks.checks.length === 0) return "no checks";
  const parts = CHECK_ORDER.flatMap((state) => {
    const n = checks.checks.filter((c) => checkClass(c.state) === state).length;
    return n > 0 ? [`${n} ${state}`] : [];
  });
  const more = checks.total > checks.checks.length ? ` (of the first ${checks.checks.length})` : "";
  return parts.join(", ") + more;
}

/** The worst state among the checks. */
function checksState(checks: PrChecks | null): PrCheckState | null {
  if (checks === null || checks.checks.length === 0) return null;
  return CHECK_ORDER.find((s) => checks.checks.some((c) => checkClass(c.state) === s)) ?? null;
}

function reviewDecisionText(decision: string | null): string {
  switch (decision) {
    case null:
      return "no review required";
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
      return "changes requested";
    case "REVIEW_REQUIRED":
      return "review required";
    default:
      return words(decision);
  }
}

function mergeableText(mergeable: string, base: string): string {
  switch (mergeable) {
    case "MERGEABLE":
      return `no conflicts with ${visible(base)}`;
    case "CONFLICTING":
      return `conflicts with ${visible(base)}`;
    default:
      return "GitHub is still checking";
  }
}

/** Copied, never run by Kodare; outside a clone of its repository the repository is named. */
function checkoutCommand(pr: Pick<PullRequest, "number" | "repo" | "inProject">): string {
  return pr.inProject
    ? `gh pr checkout ${pr.number}`
    : `gh pr checkout ${pr.number} --repo ${pr.repo}`;
}

/** As the commit document's letters. */
const FILE_STATUS: Record<string, string> = {
  added: "A",
  removed: "D",
  modified: "M",
  renamed: "R",
  copied: "C",
  changed: "T",
};

/** Before "Show all". */
const FIRST_COMMITS = 10;

export function PullRequestView({
  projectId,
  repo,
  number,
  services,
  openFile,
  openCommit,
  trusted,
}: {
  projectId: string;
  repo: string;
  number: number;
  trusted?: boolean;
  services?: PullRequestServices;
  /** `line` is 1-based. */
  openFile(path: string, line: number | null): void;
  /** Absent: commits open nothing. */
  openCommit?(hash: string): void;
}) {
  const read = useCallback(
    () =>
      services ? services.pr(projectId, repo, number) : Promise.reject(new Error("no services")),
    [services, projectId, repo, number],
  );
  const onResult = (result: PullRequestResult) => {
    if (result.kind === "pullRequest")
      setRemoteTitle(projectId, githubPrView(repo, number), visible(result.title));
  };
  const { kept, state, stale, held, release, refresh, readAt, reading, scroll } = useRemoteDocument(
    {
      projectId,
      heldKey: `view:github:${repo}#${number}`,
      enabled: !!services,
      read,
      onResult,
      trusted,
    },
  );

  const name = `${repo}#${number}`;
  useViewFocus(!services || held || state.kind !== "loading" ? name : null);
  if (!services) return <p className="documents__note">GitHub is not available here</p>;
  if (held)
    return (
      <div className="documents__note">
        <p>{visible(name)} is not loaded</p>
        <Button onClick={release}>Load pull request</Button>
      </div>
    );
  const bar = (
    <RemoteBar
      title={`Pull request ${visible(name)}`}
      reading={reading}
      readAt={readAt}
      onRefresh={refresh}
    />
  );
  if (state.kind === "loading") return <RemoteShell bar={bar} error={null} />;
  if (state.kind === "error" || state.result.kind !== "pullRequest") {
    const message =
      state.kind === "error"
        ? state.message
        : state.result.kind === "ghMissing"
          ? "GitHub CLI (gh) is missing"
          : state.result.kind === "notLoggedIn"
            ? "not logged in, run gh auth login"
            : "no such pull request, or no access to it";
    return <RemoteShell bar={bar} error={`Could not read ${visible(name)}: ${visible(message)}`} />;
  }
  return (
    <div className="pr" data-view-place="page" ref={scroll.ref} onScroll={scroll.onScroll}>
      {bar}
      {stale !== null && (
        <ErrorLine className="documents__note">Could not refresh: {visible(stale)}</ErrorLine>
      )}
      <PullRequestBody
        projectId={projectId}
        pr={state.result}
        services={services}
        openFile={openFile}
        openCommit={openCommit}
        changed={refresh}
        kept={kept}
      />
    </div>
  );
}

function PullRequestBody({
  projectId,
  pr,
  services,
  openFile,
  openCommit,
  changed,
  kept,
}: {
  projectId: string;
  pr: PullRequest;
  services: PullRequestServices;
  openFile(path: string, line: number | null): void;
  openCommit?(hash: string): void;
  changed(): void;
  /** Keeps unpublished replies across tab switches. */
  kept: RemoteView;
}) {
  const open = (url: string | null) => {
    if (url) openWithNotice(services, url);
  };
  const copy = (text: string, what: string) => copyWithNotice(services, text, what);
  const publishComment = async (body: string): Promise<PublishOutcome> => {
    let r: GithubWrite;
    try {
      r = await services.comment(pr.id, body);
    } catch (e) {
      r = { kind: "unknown", message: toIpcError(e).message };
    }
    if (r.kind === "done" || r.kind === "foundAfterFailure") changed();
    return writeOutcome("Comment", r, "the conversation");
  };
  const checkout = checkoutCommand(pr);
  const checksMark = checksState(pr.checks);
  const markdown = (text: string, title: string) => (
    <RemoteText
      projectId={projectId}
      title={title}
      text={text}
      openUrl={services.openUrl}
      notify={services.notify}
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
          <span className={`pr__state pr__state--${stateClass(pr.state, pr.draft)}`}>
            {pr.draft ? "draft" : words(pr.state)}
          </span>{" "}
          {visible(pr.author)}: <code>{visible(pr.headRef)}</code> →{" "}
          <code>{visible(pr.baseRef)}</code>
        </p>
        {/* Read-only facts: no merge, approve or request-changes button. */}
        <dl className="pr__facts facts">
          <dt>Checks</dt>
          <dd>
            {checksMark !== null && (
              <span className={`pr__check pr__check--${checksMark}`}>{checksMark}</span>
            )}{" "}
            {checksSummary(pr.checks)}
          </dd>
          <dt>Review</dt>
          <dd>
            <span className={`pr__verdict pr__verdict--${verdictClass(pr.reviewDecision ?? "")}`}>
              {reviewDecisionText(pr.reviewDecision)}
            </span>
          </dd>
          {stateClass(pr.state, false) === "open" && (
            <>
              <dt>Merge</dt>
              <dd>
                <span
                  className={`pr__merge pr__merge--${pr.mergeable === "MERGEABLE" ? "clean" : pr.mergeable === "CONFLICTING" ? "conflicts" : "unknown"}`}
                >
                  {mergeableText(pr.mergeable, pr.baseRef)}
                </span>
              </dd>
            </>
          )}
        </dl>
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
          {/* Copied, never run: Git stays read-only in Kodare. */}
          <Button title={checkout} onClick={() => copy(checkout, "the checkout command")}>
            Copy checkout command
          </Button>
        </p>
        {!pr.inProject && (
          <details className="pr__clone">
            <summary>Clone the repository…</summary>
            <p className="pr__actions">
              <Button
                title={`gh repo clone ${pr.repo}`}
                onClick={() => copy(`gh repo clone ${pr.repo}`, "the clone command")}
              >
                Copy clone command
              </Button>{" "}
              <Button title={pr.cloneUrl} onClick={() => copy(pr.cloneUrl, "the HTTPS URL")}>
                Copy HTTPS URL
              </Button>{" "}
              <Button title={pr.sshUrl} onClick={() => copy(pr.sshUrl, "the SSH URL")}>
                Copy SSH URL
              </Button>
            </p>
          </details>
        )}
      </div>
      <section className="pr__section" aria-label="Description">
        <h3>Description</h3>
        {pr.body.trim() === "" ? (
          <p className="documents__note">No description</p>
        ) : (
          markdown(pr.body, `${pr.repo}#${pr.number}`)
        )}
      </section>
      {pr.checks !== null && <ChecksSection checks={pr.checks} open={open} />}
      <FilesSection pr={pr} openFile={openFile} />
      <CommitsSection pr={pr} openCommit={openCommit} />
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
                <span className={`pr__verdict pr__verdict--${verdictClass(r.state)}`}>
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
        {pr.threads.map((t) => (
          <ThreadView
            key={t.id}
            thread={t}
            inProject={pr.inProject}
            services={services}
            openFile={openFile}
            changed={changed}
            markdown={markdown}
            kept={kept}
          />
        ))}
      </section>
      <section className="pr__section" aria-label="Conversation">
        <h3>Conversation</h3>
        {note(partial(pr.comments.length, pr.totalComments, "comments"))}
        {pr.comments.length === 0 && <p className="documents__note">No comments</p>}
        {pr.comments.map((c, i) => (
          <CommentView key={i} comment={c} markdown={markdown} />
        ))}
        {pr.id !== "" && (
          <div className="pr__comment">
            <ReplyBox
              label="Comment on the pull request"
              placeholder="Comment…"
              host="github.com"
              preview={(t) => markdown(t, "Comment preview")}
              onPublish={publishComment}
              kept={kept}
              box="conversation"
            />
          </div>
        )}
      </section>
    </>
  );
}

function ChecksSection({ checks, open }: { checks: PrChecks; open(url: string): void }) {
  const list = orderChecks(checks.checks);
  return (
    <section className="pr__section" aria-label="Checks">
      <h3>
        Checks <span className="activity__count">{checksSummary(checks)}</span>
      </h3>
      {partial(checks.checks.length, checks.total, "checks") && (
        <p className="documents__note">{partial(checks.checks.length, checks.total, "checks")}</p>
      )}
      {list.length > 0 && (
        <ul className="pr__checks" aria-label="Checks of the head commit">
          {list.map((c, i) => {
            const state = checkClass(c.state);
            return (
              <li key={`${i}:${c.name}`} className="pr__check-row">
                <span className={`pr__check pr__check--${state}`} title={words(c.outcome)}>
                  {state}
                </span>
                <span className="pr__check-name">{visible(c.name)}</span>
                {c.url !== null && (
                  <button
                    type="button"
                    className="github__link"
                    title={`Open the details of ${visible(c.name)} on GitHub`}
                    onClick={() => open(c.url!)}
                  >
                    Details
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function FilesSection({
  pr,
  openFile,
}: {
  pr: PullRequest;
  openFile(path: string, line: number | null): void;
}) {
  const name = (f: PrFile) =>
    f.previousPath !== null ? `${visible(f.previousPath)} → ${visible(f.path)}` : visible(f.path);
  const some = partial(pr.files.length, pr.totalFiles, "files");
  return (
    <ChangedFiles
      title="Changed files"
      meta={
        <span className="activity__count">
          {pr.totalFiles === 1 ? "1 file" : `${pr.totalFiles} files`},{" "}
          <span className="pr__added">+{pr.additions}</span>{" "}
          <span className="pr__removed">−{pr.deletions}</span>
        </span>
      }
      notes={
        pr.filesError !== null ? (
          <ErrorLine className="documents__note">
            Could not read the changed files: {visible(pr.filesError)}
          </ErrorLine>
        ) : (
          some !== null && <p className="documents__note">{some}</p>
        )
      }
      files={pr.files.map((f, i) => {
        const code = FILE_STATUS[f.status] ?? "?";
        const shown = visible(f.path);
        return {
          key: `${i}:${f.path}`,
          code,
          what: FILE_CODES[code] ?? words(f.status),
          name: name(f),
          meta: (
            <span className="pr__meta pr__file-stat">
              <span className="pr__added">+{f.additions}</span>{" "}
              <span className="pr__removed">−{f.deletions}</span>
            </span>
          ),
          links:
            pr.inProject && f.status !== "removed"
              ? [
                  {
                    text: "Open file",
                    label: `Open file ${shown}`,
                    title: `Open ${shown} in the project as it is now`,
                    open: () => openFile(f.path, null),
                  },
                ]
              : [],
          change: () =>
            f.patch === null || f.patch === "" ? (
              <p className="documents__note">GitHub gives no diff for this file</p>
            ) : (
              <>
                <DiffHunk hunk={f.patch} of={shown} />
                {f.patchCut && (
                  <p className="documents__note">The diff is cut; the rest is on GitHub</p>
                )}
              </>
            ),
        };
      })}
    />
  );
}

function CommitsSection({ pr, openCommit }: { pr: PullRequest; openCommit?(hash: string): void }) {
  const [all, setAll] = useState(false);
  const shown = all ? pr.commits : pr.commits.slice(0, FIRST_COMMITS);
  const opens = pr.inProject && openCommit !== undefined;
  return (
    <section className="pr__section" aria-label="Commits">
      <h3>
        Commits <span className="activity__count">{pr.totalCommits}</span>
      </h3>
      {partial(pr.commits.length, pr.totalCommits, "commits") && (
        <p className="documents__note">{partial(pr.commits.length, pr.totalCommits, "commits")}</p>
      )}
      {pr.commits.length > 0 && (
        <ul className="pr__commits" aria-label="Commits of the pull request">
          {shown.map((c) => (
            <li key={c.oid} className="pr__commit">
              {opens ? (
                <button
                  type="button"
                  className="github__link commit-doc__parent"
                  title={`Open the commit ${c.oid}`}
                  onClick={() => openCommit(c.oid)}
                >
                  {c.oid.slice(0, 8)}
                </button>
              ) : (
                <code className="commit-doc__parent">{c.oid.slice(0, 8)}</code>
              )}{" "}
              <span className="pr__commit-subject">{visible(c.headline)}</span>{" "}
              <span className="pr__meta">{visible(c.author)}</span>
            </li>
          ))}
        </ul>
      )}
      {pr.commits.length > FIRST_COMMITS && (
        <Button aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? `Show the first ${FIRST_COMMITS}` : `Show all ${pr.commits.length} commits`}
        </Button>
      )}
    </section>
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

/** Focusable: it scrolls both ways. */
function DiffHunk({ hunk, of }: { hunk: string; of: string }) {
  const lines = hunk.split("\n");
  // Read hunk by hunk, so a removed `-- x` is a removal.
  const classes = lineClasses(lines);
  return (
    <pre className="diff__text pr__hunk" role="region" tabIndex={0} aria-label={`Diff of ${of}`}>
      {lines.map((line, i) => (
        <span key={i} className={classes[i]}>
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
  kept,
}: {
  thread: PrThread;
  inProject: boolean;
  services: PullRequestServices;
  openFile(path: string, line: number | null): void;
  changed(): void;
  markdown(text: string, title: string): React.ReactNode;
  kept: RemoteView;
}) {
  const [showDiff, setShowDiff] = useState(!inProject);
  // Asks first; one `gh` run per confirmation.
  const [confirming, setConfirming] = useState(false);
  const cancelConfirm = () => setConfirming(false);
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
            title="Open at this line"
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
          <Button kind="quiet" aria-expanded={showDiff} onClick={() => setShowDiff(!showDiff)}>
            {showDiff ? "Hide diff" : "Show diff"}
          </Button>
        )}
      </div>
      {showDiff && thread.diffHunk !== "" && <DiffHunk hunk={thread.diffHunk} of={where} />}
      {thread.comments.map((c, i) => (
        <CommentView key={i} comment={c} markdown={markdown} flat />
      ))}
      {partial(thread.comments.length, thread.totalComments, "comments") && (
        <p className="documents__note">
          {partial(thread.comments.length, thread.totalComments, "comments")}
        </p>
      )}
      {confirming && (
        <ConfirmCard
          modal
          className="reply__confirm"
          label={`${resolveWord} the thread`}
          title={`${resolveWord} this thread on github.com as you?`}
          kind="primary"
          confirm={`${resolveWord} on github.com`}
          onConfirm={resolve}
          onCancel={cancelConfirm}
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
        label={`Reply to the thread on ${visible(thread.path)}`}
        placeholder="Reply…"
        host="github.com"
        preview={(t) => markdown(t, "Reply preview")}
        onPublish={publishReply}
        kept={kept}
        box={`thread:${thread.id}`}
        extra={
          <Button
            disabled={confirming}
            busy={resolving}
            onClick={() => {
              setResolveStatus(null);
              setConfirming(true);
            }}
          >
            {resolving ? `${resolveWord}: working…` : `${resolveWord}…`}
          </Button>
        }
      />
    </div>
  );
}
