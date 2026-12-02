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
// T-INV-38 (WA-23): Refresh says "Refreshing…" while it reads and the bar says when the page was read; the tab is
// titled "#12 · Title" once read; the state badge has a style for every state GitHub gives (closed too).
//
// T-INV-40 (WA-17, WA-18; DEC-000014 `pr_facts`, `pr_comment`): the head says whether the pull request is ready —
// its checks, review decision and (open ones) mergeability — read-only, with no merge, approve or request-changes
// button. The checks are listed failed first; the changed files with GitHub's patch of each (a file in the project
// opens as it is now); the commits, each opening its commit document from the project's Git (T-INV-36). "Copy
// checkout command" copies `gh pr checkout N`: Kodare never runs it (Git stays read-only, REQ-GIT-03); the clone
// commands are offered only when the project has no remote on the repository. Under the conversation a comment is
// written in the same reply box as a thread's: previewed, then published once.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { focusAfterDialog } from "../Dialog";
import { toIpcError } from "../../ipc/errors";
import type {
  GithubWrite,
  GithubWriteOn,
  PrCheck,
  PrCheckState,
  PrChecks,
  PrComment,
  PrFile,
  PrThread,
  PullRequest,
  PullRequestResult,
} from "../../ipc/types";
import { FILE_CODES } from "./CommitView";
import { visible } from "../../widgets/git/visible";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { CommentCard, ReplyBox, type PublishOutcome } from "./CommentCard";
import { lineClasses } from "./DiffView";
import { MarkdownPreview } from "./markdown/MarkdownPreview";
import { remoteView, viewsOf, type RemoteView } from "./viewState";
import { useKeptDraft, useKeptScroll } from "./keptRemote";
import type { NoticeLevel } from "../../state/notices";
import { githubPrView } from "../../state/documents";
import { setRemoteTitle } from "../../state/remoteTitles";
import { RemoteBar } from "./RemoteBar";

export interface PullRequestServices {
  pr(projectId: string, repo: string, number: number): Promise<PullRequestResult>;
  /** One `gh` run each, never repeated (T-SAFE-04). `on`: this document's project and pull request, where a write
   * that reached GitHub is recorded in the Activity (T-INV-54). */
  reply(thread: string, body: string, on: GithubWriteOn): Promise<GithubWrite>;
  resolve(thread: string, resolved: boolean, on: GithubWriteOn): Promise<GithubWrite>;
  /** A conversation comment on the pull request whose node id is `subject` (T-INV-40), as `reply`. */
  comment(subject: string, body: string, on: GithubWriteOn): Promise<GithubWrite>;
  openUrl(url: string): Promise<void>;
  copy(text: string): Promise<void>;
  notify(text: string, level?: NoticeLevel): void;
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

/** What a write came to, in the reply box's words; `place` is where to look on GitHub after an unclear end. */
export function writeOutcome(what: string, r: GithubWrite, place = "the thread"): PublishOutcome {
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
        message: `${what}: result unknown — check ${place} on GitHub before trying again (${visible(r.message)}).`,
      };
    case "failed":
      return { kind: "failed", message: `${what}: not done — ${visible(r.message)}.` };
  }
}

/** "CHANGES_REQUESTED" → "changes requested". */
const words = (s: string) => visible(s.toLowerCase().replace(/_/g, " "));

/** A pull request's state as a class name: GitHub's known values, else "unknown" (a server value never adds classes;
 * WA-23). */
export function stateClass(state: string, draft: boolean): string {
  if (draft) return "draft";
  const s = state.toLowerCase();
  return s === "open" || s === "closed" || s === "merged" ? s : "unknown";
}

/** A review's verdict as a class name, as `stateClass`. */
export function verdictClass(state: string): string {
  const s = state.toLowerCase();
  return s === "approved" ||
    s === "changes_requested" ||
    s === "commented" ||
    s === "dismissed" ||
    s === "pending"
    ? s
    : "unknown";
}

/** The order checks are listed in: what needs a look first. */
const CHECK_ORDER: readonly PrCheckState[] = ["failed", "running", "unknown", "skipped", "passed"];

/** A check's state as a class name: the known states only (as `stateClass`). */
export function checkClass(state: string): PrCheckState {
  return (CHECK_ORDER as readonly string[]).includes(state) ? (state as PrCheckState) : "unknown";
}

/** The checks failed first, then running, unknown, skipped and passed; by name within one state. */
export function orderChecks(checks: readonly PrCheck[]): PrCheck[] {
  const rank = (c: PrCheck) => CHECK_ORDER.indexOf(checkClass(c.state));
  return [...checks].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** "2 failed, 1 running, 10 passed" (states with none left out); "no checks" when there are none. */
export function checksSummary(checks: PrChecks | null): string {
  if (checks === null || checks.checks.length === 0) return "no checks";
  const parts = CHECK_ORDER.flatMap((state) => {
    const n = checks.checks.filter((c) => checkClass(c.state) === state).length;
    return n > 0 ? [`${n} ${state}`] : [];
  });
  const more = checks.total > checks.checks.length ? ` (of the first ${checks.checks.length})` : "";
  return parts.join(", ") + more;
}

/** The worst state among the checks (the head's mark): failed, running, … passed. */
export function checksState(checks: PrChecks | null): PrCheckState | null {
  if (checks === null || checks.checks.length === 0) return null;
  return CHECK_ORDER.find((s) => checks.checks.some((c) => checkClass(c.state) === s)) ?? null;
}

/** GitHub's review decision in words. */
export function reviewDecisionText(decision: string | null): string {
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

/** Whether an open pull request merges without conflicts, in words. */
export function mergeableText(mergeable: string, base: string): string {
  switch (mergeable) {
    case "MERGEABLE":
      return `no conflicts with ${visible(base)}`;
    case "CONFLICTING":
      return `conflicts with ${visible(base)}: they must be resolved first`;
    default:
      return "not known yet (GitHub is still checking); Refresh to see";
  }
}

/** The command that checks the pull request out (copied, never run by Kodare): in a clone of its repository
 * `gh pr checkout N`, else with the repository named. */
export function checkoutCommand(pr: Pick<PullRequest, "number" | "repo" | "inProject">): string {
  return pr.inProject
    ? `gh pr checkout ${pr.number}`
    : `gh pr checkout ${pr.number} --repo ${pr.repo}`;
}

/** GitHub's file status as the commit document's letter ("modified" → "M"). */
export const FILE_STATUS: Record<string, string> = {
  added: "A",
  removed: "D",
  modified: "M",
  renamed: "R",
  copied: "C",
  changed: "T",
};

/** The commits listed before "Show all". */
export const FIRST_COMMITS = 10;
/** "Show all changes" is offered up to this many files. */
export const SHOW_ALL_FILES = 50;

export function PullRequestView({
  projectId,
  repo,
  number,
  services,
  openFile,
  openCommit,
}: {
  projectId: string;
  repo: string;
  number: number;
  services?: PullRequestServices;
  /** Opens a project file at a line (1-based). */
  openFile(path: string, line: number | null): void;
  /** Opens a commit's document from the project's Git (T-INV-36); absent: commits open nothing. */
  openCommit?(hash: string): void;
}) {
  const heldKey = `view:github:${repo}#${number}`;
  // The last result is shown at once after a tab switch and refreshed in the background (T-INV-06, WA-15).
  const kept = remoteView(projectId, heldKey);
  const [state, setState] = useState<State>(() =>
    kept.result
      ? { kind: "result", result: kept.result as PullRequestResult }
      : { kind: "loading" },
  );
  // A refresh that failed while a result is shown: the result stays, with this note.
  const [stale, setStale] = useState<string | null>(null);
  const [held, setHeld] = useState(() => viewsOf(projectId).heldPages.has(heldKey));
  const [reads, setReads] = useState(0);
  // The read that last ended: while it is not `reads`, Refresh says "Refreshing…" (T-INV-38, WA-23).
  const [ended, setEnded] = useState(-1);
  const [readAt, setReadAt] = useState<number | null>(() => kept.readAt ?? null);
  const refresh = useCallback(() => setReads((n) => n + 1), []);
  useEffect(() => {
    if (!services || held) return;
    let live = true;
    const read = reads;
    services.pr(projectId, repo, number).then(
      (result) => {
        if (!live) return;
        kept.result = result;
        kept.readAt = Date.now();
        // The tab says "#12 · Title" once the title is known (WA-23).
        if (result.kind === "pullRequest")
          setRemoteTitle(projectId, githubPrView(repo, number), visible(result.title));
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
  }, [services, projectId, repo, number, reads, held, kept]);
  const scroll = useKeptScroll(kept, state.kind === "result");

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
    <RemoteBar
      title={`Pull request ${visible(name)}`}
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
  if (state.kind === "error" || state.result.kind !== "pullRequest") {
    const message =
      state.kind === "error"
        ? state.message
        : state.result.kind === "ghMissing"
          ? "the GitHub CLI (gh) was not found on PATH"
          : state.result.kind === "notLoggedIn"
            ? "gh is not logged in, or GitHub no longer accepts its login (run gh auth login)"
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
    <div className="pr" ref={scroll.ref} onScroll={scroll.onScroll}>
      {bar}
      {stale !== null && (
        <p className="documents__note" role="alert">
          Could not refresh {visible(name)}: {visible(stale)}. Showing what was read before.
        </p>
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
  /** Where unpublished replies are kept across tab switches. */
  kept: RemoteView;
}) {
  const [comment, setComment] = useKeptDraft(kept, "conversation");
  const open = (url: string | null) => {
    if (url)
      services
        .openUrl(url)
        .catch((e: unknown) =>
          services.notify(`Could not open the page: ${toIpcError(e).message}`, "error"),
        );
  };
  const copy = (text: string, what: string) =>
    services
      .copy(text)
      .then(() => services.notify(`Copied ${what}.`, "info"))
      .catch((e: unknown) =>
        services.notify(`Could not copy ${what}: ${toIpcError(e).message}`, "error"),
      );
  const on: GithubWriteOn = { project: projectId, repo: pr.repo, number: pr.number };
  const publishComment = async (body: string): Promise<PublishOutcome> => {
    let r: GithubWrite;
    try {
      r = await services.comment(pr.id, body, on);
    } catch (e) {
      r = { kind: "unknown", message: toIpcError(e).message };
    }
    if (r.kind === "done" || r.kind === "foundAfterFailure") changed();
    return writeOutcome("Comment", r, "the conversation");
  };
  const checkout = checkoutCommand(pr);
  const checksMark = checksState(pr.checks);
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
      diagrams={false}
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
          {visible(pr.author)} wants to merge <code>{visible(pr.headRef)}</code> into{" "}
          <code>{visible(pr.baseRef)}</code> in {visible(pr.repo)}
        </p>
        {/* Read-only facts (DEC-000014 `pr_facts`): no merge, approve or request-changes button. */}
        <dl className="pr__facts">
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
          {/* Copied, never run: Git stays read-only in Kodare (REQ-GIT-03, DEC-000014 `git_scope`). */}
          <button
            type="button"
            title={`${checkout} — copied for a terminal; Kodare does not run it`}
            onClick={() => copy(checkout, "the checkout command")}
          >
            Copy checkout command
          </button>
        </p>
        {!pr.inProject && (
          <details className="pr__clone">
            <summary>Clone the repository…</summary>
            <p className="pr__actions">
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
              <button
                type="button"
                title={pr.sshUrl}
                onClick={() => copy(pr.sshUrl, "the SSH URL")}
              >
                Copy SSH URL
              </button>
            </p>
          </details>
        )}
      </div>
      <section className="pr__section" aria-label="Description">
        <h3>Description</h3>
        {pr.body.trim() === "" ? (
          <p className="documents__note">No description.</p>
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
        {pr.threads.length === 0 && <p className="documents__note">No review comments.</p>}
        {pr.threads.map((t) => (
          <ThreadView
            key={t.id}
            thread={t}
            inProject={pr.inProject}
            on={on}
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
        {pr.comments.length === 0 && <p className="documents__note">No comments yet.</p>}
        {pr.comments.map((c, i) => (
          <CommentView key={i} comment={c} markdown={markdown} />
        ))}
        {/* DEC-000014 `pr_comment`: the reply box's flow (preview, publish once); no approve. */}
        {pr.id !== "" && (
          <div className="pr__comment">
            <ReplyBox
              label="Comment on the pull request"
              placeholder="Comment…"
              value={comment}
              onChange={setComment}
              host="github.com"
              preview={(t) => markdown(t, "Comment preview")}
              onPublish={publishComment}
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
      {list.length === 0 ? (
        <p className="documents__note">GitHub lists no checks for the head commit.</p>
      ) : (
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
  const ids = useId();
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const toggle = (i: number) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  const all = open.size === pr.files.length;
  const name = (f: PrFile) =>
    f.previousPath !== null ? `${visible(f.previousPath)} → ${visible(f.path)}` : visible(f.path);
  return (
    <section className="pr__section" aria-labelledby={`${ids}-files`}>
      <div className="commit-doc__files-head">
        <h3 id={`${ids}-files`}>Changed files</h3>
        <span className="activity__count">
          {pr.totalFiles === 1 ? "1 file" : `${pr.totalFiles} files`},{" "}
          <span className="pr__added">+{pr.additions}</span>{" "}
          <span className="pr__removed">−{pr.deletions}</span>
        </span>
        {pr.files.length > 1 && pr.files.length <= SHOW_ALL_FILES && (
          <button
            type="button"
            onClick={() => setOpen(all ? new Set() : new Set(pr.files.map((_, i) => i)))}
          >
            {all ? "Hide all changes" : "Show all changes"}
          </button>
        )}
      </div>
      {pr.filesError !== null && (
        <p className="documents__note" role="alert">
          Could not read the changed files: {visible(pr.filesError)}
        </p>
      )}
      {pr.filesError === null && partial(pr.files.length, pr.totalFiles, "files") !== null && (
        <p className="documents__note">{partial(pr.files.length, pr.totalFiles, "files")}</p>
      )}
      {pr.filesError === null && pr.files.length === 0 && (
        <p className="documents__note">No files changed.</p>
      )}
      {pr.files.length > 0 && (
        <ul className="commit-doc__files" aria-label="Changed files">
          {pr.files.map((f, i) => {
            const code = FILE_STATUS[f.status] ?? "?";
            const what = FILE_CODES[code] ?? words(f.status);
            const isOpen = open.has(i);
            const changeId = `${ids}-change-${i}`;
            const openable = pr.inProject && f.status !== "removed";
            return (
              <li key={`${i}:${f.path}`} className="commit-doc__file">
                <div className="commit-doc__file-row">
                  <button
                    type="button"
                    className="commit-doc__toggle"
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? changeId : undefined}
                    title={`${isOpen ? "Hide" : "Show"} the change in ${name(f)}`}
                    onClick={() => toggle(i)}
                  >
                    <span className="commit-doc__code" title={what} aria-label={what}>
                      {code}
                    </span>
                    <span className="commit-doc__name">{name(f)}</span>
                  </button>
                  <span className="pr__meta pr__file-stat">
                    <span className="pr__added">+{f.additions}</span>{" "}
                    <span className="pr__removed">−{f.deletions}</span>
                  </span>
                  {openable && (
                    <button
                      type="button"
                      className="github__link"
                      title={`Open ${visible(f.path)} in the project as it is now`}
                      onClick={() => openFile(f.path, null)}
                    >
                      Open file
                    </button>
                  )}
                </div>
                {isOpen && (
                  <div id={changeId} className="commit-doc__change">
                    {f.patch === null || f.patch === "" ? (
                      <p className="documents__note">
                        GitHub gives no diff for this file (a binary file or a large change): open
                        the pull request on GitHub.
                      </p>
                    ) : (
                      <>
                        <DiffHunk hunk={f.patch} />
                        {f.patchCut && (
                          <p className="documents__note">
                            The diff is cut: open the pull request on GitHub for all of it.
                          </p>
                        )}
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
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
      {opens && pr.commits.length > 0 && (
        <p className="documents__note">
          A commit opens from the project&apos;s Git: one not fetched yet is not found until it is.
        </p>
      )}
      {pr.commits.length === 0 ? (
        <p className="documents__note">No commits.</p>
      ) : (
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
        <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? `Show the first ${FIRST_COMMITS}` : `Show all ${pr.commits.length} commits`}
        </button>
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

/** A diff hunk with its added and removed lines marked (the Diff view's colours). */
export function DiffHunk({ hunk }: { hunk: string }) {
  const lines = hunk.split("\n");
  // Read hunk by hunk, so a removed `-- x` is a removal (T-INV-33, WA-03).
  const classes = lineClasses(lines);
  return (
    <pre className="diff__text pr__hunk" aria-label="Diff">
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
  on,
  services,
  openFile,
  changed,
  markdown,
  kept,
}: {
  thread: PrThread;
  inProject: boolean;
  on: GithubWriteOn;
  services: PullRequestServices;
  openFile(path: string, line: number | null): void;
  changed(): void;
  markdown(text: string, title: string): React.ReactNode;
  kept: RemoteView;
}) {
  const [showDiff, setShowDiff] = useState(!inProject);
  const [reply, setReply] = useKeptDraft(kept, `thread:${thread.id}`);
  // Resolve / Unresolve asks first; one `gh` run per confirmation (T-SAFE-04).
  const [confirming, setConfirming] = useState(false);
  // The question is modal (TASK-000085): Cancel gives the focus back to the button that asked.
  const asker = useRef<HTMLButtonElement>(null);
  const cancelConfirm = () => {
    setConfirming(false);
    focusAfterDialog(() => asker.current);
  };
  const [resolving, setResolving] = useState(false);
  const [resolveStatus, setResolveStatus] = useState<PublishOutcome | null>(null);
  const where = `${visible(thread.path)}${thread.line !== null ? `:${thread.line}` : ""}`;
  const resolveWord = thread.resolved ? "Unresolve" : "Resolve";
  const publishReply = async (body: string): Promise<PublishOutcome> => {
    let r: GithubWrite;
    try {
      r = await services.reply(thread.id, body, on);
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
      .resolve(thread.id, !thread.resolved, on)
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
          modal
          className="reply__confirm"
          label={`${resolveWord} the thread`}
          title={`${resolveWord} this thread on github.com as you?`}
          onEscape={cancelConfirm}
          actions={
            <>
              <DialogButton kind="accent" onClick={resolve}>
                {resolveWord} on github.com
              </DialogButton>
              {/* The safe answer has the focus (the button that asked is disabled meanwhile). */}
              <DialogButton autoFocus onClick={cancelConfirm}>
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
            ref={asker}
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
