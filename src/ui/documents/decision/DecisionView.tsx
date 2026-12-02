// A decision's document (T-M7-01: the tab and its states; T-M7-03: the decision itself, read-only). One component for
// the Documents tab and the Decision Inbox window (T-M7-06): it reads only the decisions store, and what it opens goes
// through `links` (files in Documents at a line through the path guard, other decisions, History, external links
// after a question). While mounted the decision is loaded and kept current (`watchDetail`).
//
// Order (the user's, T-M7-03 "UI quality"): the title with the status and whether it blocks work; why Claude needs the
// answer; the questions with their options, previews and Claude's recommendation; then the background, what depends on
// it, the alternatives Claude dropped, the files it points to, related decisions, and every answer version. A closed
// (withdrawn, superseded) decision says so first and is shown dimmed; an invalid one lists its files' problems.
//
// All decision text is untrusted (REQ-DEC-17): plain fields are shown as text, Markdown fields inert
// (DecisionMarkdown.tsx).
//
// Answering (T-M7-04, `answering`): a pending decision's questions are the answer form (AnswerForm.tsx); an answered
// one offers "Correct answer" under the title, which turns them into the form pre-filled (D-163). Auto mode (D-165):
// the proposal banner counts down with Pause; any interaction with the decision — a click, a key, focus in it — pauses
// the countdown for good (the view's own first focus does not count).
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import {
  detailKey,
  markerOf,
  viewFrom,
  type DecisionsStore,
  type DecisionView as View,
} from "../../../state/decisions";
import type {
  DecisionDetail,
  DecisionEntry,
  DecisionsUnavailable,
  DecisionWarningCode,
} from "../../../ipc/types";
import { toIpcError } from "../../../ipc/errors";
import { DialogButton, DialogCard } from "../../common/DialogCard";
import { modalOpen } from "../../Dialog";
import { returnToWidget } from "../../../widgets/decisions/focusReturn";
import {
  secondsLeft,
  type AutoState,
  type DecisionAutoState,
  type DecisionAutoStore,
} from "../../../state/decisionAuto";
import { AnswerForm } from "./AnswerForm";
import { AnswerHistory, Problems } from "./AnswerHistory";
import { createDecisionDrafts, type DraftsStore } from "./drafts";
import { DecisionMarkdown } from "./DecisionMarkdown";
import { LostAnswerBanner } from "./LostAnswerBanner";
import { QuestionCard, type TextLinks } from "./QuestionCard";
import {
  activeVersion,
  answerFor,
  CATEGORY_TEXT,
  dateText,
  fileStatusText,
  fullStatusText,
  optionsOf,
  projectPath,
  statusText,
  visible,
  waitingAfter,
} from "./render";

export { statusText };

/** What the view can open. Without it (or a member) the matching text is shown but not clickable. */
export interface DecisionLinks {
  /** A project file (relative to the project root) in Documents, at `line` (1-based) when given. */
  openFile?(path: string, line: number | null): void;
  /** Another decision of the project. */
  openDecision?(id: string): void;
  /** The project's decision history. */
  openHistory?(): void;
  /** Opens an http(s) / mailto URL in the system browser (asked first, here). */
  openUrl?(url: string): Promise<void>;
  notify?(text: string): void;
}

export interface DecisionViewProps {
  projectId: string;
  decisionId: string;
  decisions: DecisionsStore;
  /** "Initialize structure" when the AI workspace has no `decisions/` folder (the widget's action, T-M7-02);
   * without it the view says where to find it. */
  initialize?(): void;
  links?: DecisionLinks;
  /** The answer / correct-answer slot under the title; it replaces "Correct answer". */
  renderAnswer?(detail: DecisionDetail): ReactNode;
  /** Answering in this view (T-M7-04): the drafts and auto mode's countdowns; without it the view is read-only
   * (no answer button; the app always passes it). */
  answering?: DecisionAnswering;
}

/** What the view answers with (T-M7-04). */
export interface DecisionAnswering {
  drafts: DraftsStore;
  auto?: DecisionAutoStore;
}

export function DecisionView({
  projectId,
  decisionId,
  decisions,
  initialize,
  links = {},
  renderAnswer,
  answering,
}: DecisionViewProps) {
  useEffect(
    () => decisions.getState().watchDetail(projectId, decisionId),
    [decisions, projectId, decisionId],
  );
  // Selected by reference, combined here (a selector must not return a new object each time).
  const project = useStore(decisions, (s) => s.byProject[projectId]);
  const detail = useStore(decisions, (s) => s.details[detailKey(projectId, decisionId)]);
  const archived = useStore(decisions, (s) => s.archived[projectId]);
  const view = useMemo(
    () => viewFrom(project, detail, decisionId, archived),
    [project, detail, decisionId, archived],
  );
  const entries = project?.kind === "ready" ? project.summary.entries : [];
  // An external link asks first, with the URL in full (as the HTML page's links do, RV-08).
  const [asked, setAsked] = useState<string | null>(null);
  const textLinks: TextLinks = {
    onExternalLink: links.openUrl ? (url) => setAsked(url) : undefined,
    notify: links.notify,
  };
  const answer = (open: boolean) => {
    const url = asked;
    setAsked(null);
    if (open && url && links.openUrl)
      links
        .openUrl(url)
        .catch((e: unknown) => links.notify?.(`Could not open the link: ${toIpcError(e).message}`));
  };
  // When the decision first shows, the focus goes to its first unanswered question (an open decision), else to the
  // view's first control — unless the user is typing somewhere else (a restored tab must not take the terminal's).
  const root = useRef<HTMLDivElement>(null);
  const focusedFor = useRef<string | null>(null);
  // The view's own first focus is not the user stepping in (auto mode's countdown keeps running).
  const ownFocus = useRef(false);
  const loaded = view.kind === "ready" && view.detail !== null;
  const open = view.kind === "ready" && view.entry.status === "pending";
  const closed =
    view.kind === "ready" &&
    (view.entry.status === "withdrawn" || view.entry.status === "superseded");
  useEffect(() => {
    const el = root.current;
    if (!loaded || !el || focusedFor.current === decisionId) return;
    focusedFor.current = decisionId;
    if (typingElsewhere(el)) return;
    // A closed decision (F-M7-06): the view itself, not its first read-only option.
    const target = closed
      ? el
      : ((open ? el.querySelector<HTMLElement>(FIRST_UNANSWERED) : null) ??
        el.querySelector<HTMLElement>(FOCUSABLE) ??
        el);
    ownFocus.current = true;
    target.focus({ preventScroll: true });
    ownFocus.current = false;
  }, [loaded, open, closed, decisionId]);
  // Any interaction with the decision stops auto mode's countdown for good (D-165, §7.3).
  const stepIn = () => {
    if (!ownFocus.current) answering?.auto?.getState().pause(projectId, decisionId);
  };
  // Esc goes back to the decision's row in the Decisions widget (AC-M7-09), when a widget shows it.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || asked !== null) return;
    if (returnToWidget(projectId, decisionId)) e.preventDefault();
  };
  return (
    <div
      ref={root}
      className="decision"
      aria-label={`Decision ${decisionId}`}
      role="region"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onKeyDownCapture={stepIn}
      onPointerDownCapture={stepIn}
      onFocusCapture={stepIn}
    >
      <Body
        view={view}
        projectId={projectId}
        decisionId={decisionId}
        entries={entries}
        initialize={initialize}
        links={links}
        textLinks={textLinks}
        renderAnswer={renderAnswer}
        answering={answering}
        reload={() => {
          decisions.getState().reloadDetail(projectId, decisionId);
          return decisions.getState().fetchDetail(projectId, decisionId);
        }}
        retry={() => decisions.getState().reloadDetail(projectId, decisionId)}
      />
      {asked !== null && (
        <DialogCard
          modal
          tone="warning"
          label="Open link"
          title="Open a link from this decision?"
          onEscape={() => answer(false)}
          actions={
            <>
              <DialogButton kind="success" onClick={() => answer(true)}>
                Open
              </DialogButton>
              <DialogButton autoFocus onClick={() => answer(false)}>
                Cancel
              </DialogButton>
            </>
          }
        >
          <p>
            Claude Code wrote this link. Open <code>{visible(asked)}</code> in your browser?
          </p>
        </DialogCard>
      )}
    </div>
  );
}

/** What the view's first control is (the fallback focus when no question waits for an answer). */
const FOCUSABLE = "button:not([disabled]), [href], input, select, textarea, [tabindex='0']";
/** An open decision's first question without an answer: its options' tab stop or its text field. */
const FIRST_UNANSWERED = [
  ".decision-q[data-unanswered] [tabindex='0']",
  ".decision-q[data-unanswered] .decision-q__textbox input",
  ".decision-q[data-unanswered] .decision-q__textbox textarea",
].join(", ");

/** Whether the user is typing outside the view (a text field, an editor, a terminal). */
function typingElsewhere(view: HTMLElement): boolean {
  const a = document.activeElement;
  if (!a || a === document.body || view.contains(a)) return false;
  return (
    a.matches("input, textarea, select, [contenteditable=''], [contenteditable='true']") ||
    a.closest(".xterm, .cm-editor") !== null
  );
}

export function unavailableText(u: DecisionsUnavailable): string {
  switch (u.reason) {
    case "aiWorkspace":
      return "The project's AI workspace cannot be used right now. Settings › Project › AI workspace says why.";
    case "noFolder":
      return "The project's AI workspace has no decisions/ folder yet.";
    case "unreadable":
      return `The decisions/ folder cannot be read${u.detail ? `: ${u.detail}` : "."}`;
  }
}

interface BodyProps {
  view: View;
  projectId: string;
  decisionId: string;
  entries: DecisionEntry[];
  initialize?: () => void;
  links: DecisionLinks;
  textLinks: TextLinks;
  renderAnswer?: (detail: DecisionDetail) => ReactNode;
  answering?: DecisionAnswering;
  reload(): Promise<DecisionDetail>;
  retry(): void;
}

function Body({ view, decisionId, initialize, retry, ...rest }: BodyProps) {
  switch (view.kind) {
    case "loading":
      return <p className="documents__note">Loading {decisionId}…</p>;
    case "missing":
      return (
        <p className="documents__note" role="status">
          This decision no longer exists in decisions/.
        </p>
      );
    case "unavailable":
      return (
        <div className="documents__note" role="status">
          <p>{unavailableText(view.unavailable)}</p>
          {view.unavailable.reason === "noFolder" &&
            (initialize ? (
              <DialogButton onClick={initialize}>Initialize structure</DialogButton>
            ) : (
              <p>Initialize structure in Settings › Project › AI workspace creates it.</p>
            ))}
        </div>
      );
    case "error":
      return (
        <div className="documents__note" role="alert">
          <p>
            Could not read {decisionId}: {view.message}
          </p>
          <DialogButton onClick={retry}>Try again</DialogButton>
        </div>
      );
    case "ready":
      return (
        <Ready entry={view.entry} detail={view.detail} error={view.error} retry={retry} {...rest} />
      );
  }
}

function Ready({
  entry,
  detail,
  error,
  retry,
  entries,
  links,
  textLinks,
  renderAnswer,
  answering,
  projectId,
  reload,
}: {
  entry: DecisionEntry;
  detail: DecisionDetail | null;
  error: string | null;
  retry(): void;
  entries: DecisionEntry[];
  links: DecisionLinks;
  textLinks: TextLinks;
  renderAnswer?: (detail: DecisionDetail) => ReactNode;
  answering?: DecisionAnswering;
  projectId: string;
  reload(): Promise<DecisionDetail>;
}) {
  const marker = markerOf(entry);
  const closed = entry.status === "withdrawn" || entry.status === "superseded";
  const blocking = (detail?.priority ?? entry.priority) === "blocking";
  const f = detail?.decision ?? null;
  const title = detail?.title ?? entry.title;
  const created = detail?.createdAt ?? entry.createdAt;
  const blocked = detail?.blockedTasks ?? entry.blockedTasks;
  const category = detail?.category ?? entry.category;
  const active = detail ? activeVersion(detail) : null;
  const titleId = useId();
  return (
    <article
      className={`decision__doc${closed ? " decision__doc--closed" : ""}`}
      aria-labelledby={titleId}
    >
      <header className="decision__head">
        <div className="decision__badges">
          <span className="decision__id">{entry.id}</span>
          <span className={`decision-pill decision-pill--${marker ?? "none"}`}>
            {fullStatusText(entry.status, detail?.was ?? entry.was)}
            {entry.status === "answered" && entry.activeVersion !== null && entry.activeVersion > 1
              ? ` · version ${entry.activeVersion}`
              : ""}
          </span>
          {blocking && !closed && entry.status !== "answered" && (
            <span className="decision-pill decision-pill--blocking">Blocking work</span>
          )}
          {category && <span className="decision__category">{CATEGORY_TEXT[category]}</span>}
          {(detail?.requiresHuman ?? entry.requiresHuman) && (
            <span
              className="decision__category"
              title="Claude Code may not answer this decision automatically."
            >
              Only you can answer
            </span>
          )}
        </div>
        <h2 id={titleId} className="decision__title">
          {title !== null ? visible(title) : entry.id}
        </h2>
        <p className="decision__meta">
          {created && <span>Asked {dateText(created)}</span>}
          {f?.context.task_id && <span>Raised by task {visible(f.context.task_id)}</span>}
          {blocked.length > 0 && (
            <span>
              {closed || entry.status === "answered" ? "Was blocking" : "Blocks"}{" "}
              {blocked.map((t) => (
                <code key={t} className="decision__task">
                  {visible(t)}
                </code>
              ))}
            </span>
          )}
        </p>
        <div className="decision__actions">
          {detail &&
            !closed &&
            entry.status !== "invalid" &&
            (renderAnswer ? (
              renderAnswer(detail)
            ) : answering ? (
              <CorrectButton projectId={projectId} detail={detail} drafts={answering.drafts} />
            ) : null)}
          {links.openHistory && (
            <DialogButton onClick={links.openHistory}>All decisions</DialogButton>
          )}
          <NextWaiting
            projectId={projectId}
            entry={entry}
            entries={entries}
            drafts={answering?.drafts}
            open={links.openDecision}
          />
        </div>
      </header>

      {error !== null && (
        <p className="decision__banner decision__banner--danger" role="alert">
          Could not read the latest version: {error}{" "}
          <DialogButton onClick={retry}>Try again</DialogButton>
        </p>
      )}
      {detail === null ? (
        <p className="documents__note">Loading…</p>
      ) : (
        <Content
          entry={entry}
          detail={detail}
          entries={entries}
          links={links}
          textLinks={textLinks}
          answered={active !== null}
          projectId={projectId}
          answering={answering}
          reload={reload}
        />
      )}
    </article>
  );
}

/** "Correct answer…" on an answered decision (D-163): the questions become the form, pre-filled with the active
 * answer. Hidden while a correction is open (its Cancel is in the form). */
function CorrectButton({
  projectId,
  detail,
  drafts,
}: {
  projectId: string;
  detail: DecisionDetail;
  drafts: DraftsStore;
}) {
  const correcting = useStore(
    drafts,
    (s) => s.drafts[detailKey(projectId, detail.id)]?.mode === "correct",
  );
  // An archived decision is read-only (T-INV-50): reconsidering it is a new decision.
  if (detail.status !== "answered" || detail.archived || correcting || !detail.decision)
    return null;
  return (
    <DialogButton
      onClick={(e) => {
        drafts.getState().start(projectId, detail, "correct");
        const doc = e.currentTarget.closest(".decision");
        setTimeout(() => {
          if (!modalOpen())
            doc?.querySelector<HTMLElement>(`.decision-form ${QUESTION_TAB_STOP}`)?.focus();
        }, 0);
      }}
    >
      Correct answer…
    </DialogButton>
  );
}

/**
 * "Next waiting decision (N left)" (T-INV-48, WB-25): on a decision that no longer waits — answered or closed, or just
 * saved here (before the watcher shows it) — while others of the project wait; it opens the first of them (blocking
 * first). Right after a save it says when nothing else waits. AnswerForm focuses it after a save.
 */
function NextWaiting({
  projectId,
  entry,
  entries,
  drafts,
  open,
}: {
  projectId: string;
  entry: DecisionEntry;
  entries: DecisionEntry[];
  drafts?: DraftsStore;
  open?: (id: string) => void;
}) {
  const justSaved = useStore(
    drafts ?? NO_DRAFTS,
    (s) => s.drafts[detailKey(projectId, entry.id)]?.phase === "saved",
  );
  if (!open || (entry.status === "pending" && !justSaved)) return null;
  const waiting = waitingAfter(entries, entry.id);
  const next = waiting[0];
  if (!next)
    return justSaved ? (
      <span className="decision__next-none" role="status">
        Nothing else is waiting for you.
      </span>
    ) : null;
  return (
    <DialogButton
      kind={justSaved ? "accent" : "neutral"}
      className="decision__next-button"
      title={`Open ${next.id}${next.title ? ` — ${visible(next.title)}` : ""}`}
      onClick={() => open(next.id)}
    >
      Next waiting decision ({waiting.length} left)
    </DialogButton>
  );
}

/** A question's first tab stop in the form. */
const QUESTION_TAB_STOP = "[tabindex='0'], input, textarea";

const WARNING_TEXT: Record<DecisionWarningCode, string> = {
  unknown_supersedes: "names a decision it supersedes that does not exist",
  unknown_related: "names a related decision that does not exist",
  unknown_superseded_by: "is superseded by a decision that does not exist (yet)",
};

function Content({
  entry,
  detail,
  entries,
  links,
  textLinks,
  answered,
  projectId,
  answering,
  reload,
}: {
  entry: DecisionEntry;
  detail: DecisionDetail;
  entries: DecisionEntry[];
  links: DecisionLinks;
  textLinks: TextLinks;
  answered: boolean;
  projectId: string;
  answering?: DecisionAnswering;
  reload(): Promise<DecisionDetail>;
}) {
  const f = detail.decision;
  const active = activeVersion(detail);
  const closure = detail.closure?.closure ?? null;
  const proposal = detail.proposal?.state === "open" ? (detail.proposal.proposal ?? null) : null;
  const incomplete = detail.files.filter((x) => x.status === "incomplete");
  const withProblems = detail.files.filter(
    (x) => x.problems.length > 0 || x.status === "invalid" || x.status === "orphan",
  );
  const decisionLink = (id: string) => (
    <DecisionLink key={id} id={id} entries={entries} open={links.openDecision} />
  );
  // The form: a pending decision's questions, or an answered one's while a correction is open.
  const draftMode = useStore(
    answering?.drafts ?? NO_DRAFTS,
    (s) => s.drafts[detailKey(projectId, detail.id)]?.mode ?? null,
  );
  const formMode =
    !answering || !f
      ? null
      : detail.status === "pending"
        ? "answer"
        : detail.status === "answered" && !detail.archived && draftMode !== null
          ? draftMode
          : null;
  const used = detail.used?.used ?? null;
  return (
    <>
      {detail.archived && (
        <Banner tone="closed" title="Archived — read-only">
          <p>
            Kodare moved this decision into decisions/archive/ with its files unchanged. It cannot
            be corrected; to reconsider it, Claude Code creates a new decision that supersedes it.
          </p>
        </Banner>
      )}
      {used && detail.used?.current && (
        <p className="decision__banner" role="status">
          Claude Code marked this answer used on {dateText(used.used_at)}
          {detail.archived ? "." : "; Kodare archives it."}
        </p>
      )}
      {detail.status === "withdrawn" && (
        <Banner
          tone="closed"
          title={`Withdrawn by Claude${closure ? ` on ${dateText(closure.closed_at)}` : ""}`}
        >
          <p>
            This decision is closed and needs no answer.
            {detail.was === "answered" && " It had been answered; the answer stays below."}
          </p>
          {closure?.reason && <DecisionMarkdown text={closure.reason} {...textLinks} />}
        </Banner>
      )}
      {detail.status === "superseded" && (
        <Banner tone="closed" title="Superseded — replaced by a newer decision">
          <p>
            Claude replaced this decision with {detail.supersededBy.map(decisionLink)}. It needs no
            answer; answer the newer one instead.
          </p>
          {closure?.reason && <DecisionMarkdown text={closure.reason} {...textLinks} />}
        </Banner>
      )}
      {detail.status === "invalid" && (
        <Banner tone="danger" title="This decision's files are not valid">
          <p>
            Kodare cannot show it as a question or take an answer until Claude Code fixes the files
            listed under “Files in decisions/”.
          </p>
        </Banner>
      )}
      {detail.editedAfterSeen && (
        <Banner tone="warning" title="Changed after Kodare first showed it">
          <p>
            Claude changed this decision after it was first seen
            {detail.firstSeen ? ` (${dateText(detail.firstSeen)})` : ""}. Read it again before you
            answer.
          </p>
        </Banner>
      )}
      <LostAnswerBanner detail={detail} />
      {incomplete.length > 0 && (
        <p className="decision__banner" role="status">
          {incomplete.map((x) => visible(x.name)).join(", ")}{" "}
          {incomplete.length === 1 ? "is" : "are"} being written; Kodare checks again in a moment.
        </p>
      )}
      {proposal && entry.status === "pending" && (
        <ProposalBanner
          projectId={projectId}
          decisionId={detail.id}
          auto={answering?.auto}
          form={formMode !== null}
        >
          {f && (
            <ul className="decision__proposal">
              {proposal.answers.map((a) => {
                const q = f.questions.find((x) => x.id === a.question_id);
                const labels = (a.option_ids ?? []).map(
                  (id) => (q && optionsOf(q).find((o) => o.id === id)?.label) ?? id,
                );
                if (a.other_text !== undefined) labels.push(`Other: ${a.other_text}`);
                if (a.text !== undefined) labels.push(a.text);
                return (
                  <li key={a.question_id}>
                    <strong>{visible(q?.header ?? a.question_id)}:</strong>{" "}
                    {labels.map(visible).join(", ")}
                  </li>
                );
              })}
            </ul>
          )}
          {proposal.rationale && (
            <div className="decision__proposal-why">
              <span className="decision-q__comment-label">Claude's reason: </span>
              <DecisionMarkdown text={proposal.rationale} {...textLinks} />
            </div>
          )}
        </ProposalBanner>
      )}

      {f && (
        <>
          <Section title="Why Claude needs your answer" className="decision__why">
            <DecisionMarkdown text={f.context.why_human_input} {...textLinks} />
          </Section>

          <Section
            title={
              f.questions.length === 1 ? "The question" : `The questions (${f.questions.length})`
            }
          >
            {formMode !== null && answering ? (
              <AnswerForm
                projectId={projectId}
                detail={detail}
                drafts={answering.drafts}
                mode={formMode}
                links={textLinks}
                reload={reload}
              />
            ) : (
              f.questions.map((q, i) => (
                <QuestionCard
                  key={q.id}
                  decision={f}
                  question={q}
                  index={i}
                  answer={answerFor(active, q.id)}
                  answered={answered}
                  links={textLinks}
                  closed={entry.status === "withdrawn" || entry.status === "superseded"}
                />
              ))
            )}
          </Section>

          <Section title="Background">
            <DecisionMarkdown text={f.context.description} {...textLinks} />
          </Section>
          <Section title="What depends on the answer">
            <DecisionMarkdown text={f.context.impact} {...textLinks} />
          </Section>
          {f.context.alternatives && (
            <Section title="Alternatives Claude considered and dropped">
              <DecisionMarkdown text={f.context.alternatives} {...textLinks} />
            </Section>
          )}
          {f.context.files.length > 0 && (
            <Section title="Files">
              <ul className="decision__files">
                {f.context.files.map((file, i) => {
                  const missing = detail.missingFiles.includes(file.path);
                  const where = `${visible(file.path)}${file.line !== undefined ? `:${file.line}` : ""}`;
                  return (
                    <li key={i}>
                      {missing || !links.openFile || !projectPath(file.path) ? (
                        <code className="decision__file decision__file--text">{where}</code>
                      ) : (
                        <button
                          type="button"
                          className="decision__file"
                          title={`Open ${where} in Documents`}
                          onClick={() => links.openFile!(file.path, file.line ?? null)}
                        >
                          {where}
                        </button>
                      )}
                      {missing && (
                        <span className="decision__missing"> — not found in the project</span>
                      )}
                      {file.note && (
                        <span className="decision__file-note"> — {visible(file.note)}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Section>
          )}
        </>
      )}

      {(detail.supersedes.length > 0 ||
        detail.supersededBy.length > 0 ||
        detail.related.length > 0 ||
        detail.referencedBy.length > 0) && (
        <Section title="Related decisions">
          <dl className="decision__related">
            {detail.supersedes.length > 0 && (
              <Related label="Replaces">{detail.supersedes.map(decisionLink)}</Related>
            )}
            {detail.supersededBy.length > 0 && (
              <Related label="Replaced by">{detail.supersededBy.map(decisionLink)}</Related>
            )}
            {detail.related.length > 0 && (
              <Related label="See also">{detail.related.map(decisionLink)}</Related>
            )}
            {detail.referencedBy.length > 0 && (
              <Related label="Mentioned by">{detail.referencedBy.map(decisionLink)}</Related>
            )}
          </dl>
          {detail.warnings.length > 0 && (
            <ul className="decision__warnings">
              {detail.warnings.map((w, i) => (
                <li key={i}>
                  This decision {WARNING_TEXT[w.code]}: {visible(w.id)}.
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {detail.answers.length > 0 && (
        <Section
          title={
            detail.answers.length === 1
              ? "Answer"
              : `Answer history (${detail.answers.length} versions)`
          }
        >
          <AnswerHistory detail={detail} links={textLinks} />
        </Section>
      )}

      {(withProblems.length > 0 || detail.status === "invalid") && (
        <Section title="Files in decisions/">
          <ul className="decision__folder">
            {detail.files.map((x) => (
              <li
                key={x.name}
                className={`decision__folder-file decision__folder-file--${x.status}`}
              >
                <code>{visible(x.name)}</code>{" "}
                <span className="decision__folder-status">{fileStatusText(x.status)}</span>
                {x.detail && <span> — {visible(x.detail)}</span>}
                {x.problems.length > 0 && <Problems problems={x.problems} file={x.name} />}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

/** Claude's open proposal (auto mode, §7.3): the countdown with Pause while it runs, then what became of it. */
function ProposalBanner({
  projectId,
  decisionId,
  auto,
  form,
  children,
}: {
  projectId: string;
  decisionId: string;
  auto?: DecisionAutoStore;
  /** The answer form shows (the proposal is pre-selected in it). */
  form: boolean;
  children: ReactNode;
}) {
  const key = detailKey(projectId, decisionId);
  const state: AutoState | undefined = useStore(auto ?? NO_AUTO, (s) => s.states[key]);
  const left = useStore(auto ?? NO_AUTO, (s) => secondsLeft(s.states[key], s.at));
  const suggestion = form
    ? "It is pre-selected in the questions below as a suggestion: change what you like, then review and save it as your answer."
    : "It is not an answer yet: the decision stays open until it is accepted or you answer it.";
  switch (state?.kind) {
    case "running":
      return (
        <div className="decision__banner decision__banner--auto" role="timer" aria-live="off">
          <div className="decision__countdown">
            <p className="decision__banner-title">
              Claude Code will answer in <span className="decision__seconds">{left ?? 0} s</span>
            </p>
            <DialogButton
              kind="accent"
              onClick={() => auto?.getState().pause(projectId, decisionId)}
            >
              Pause
            </DialogButton>
          </div>
          <p>
            Auto mode: when the countdown ends, Kodare saves Claude&apos;s proposal below as the
            answer. Pause — or click, type or focus anything in this decision — and it waits for
            you.
          </p>
          {children}
        </div>
      );
    case "committing":
      return (
        <Banner tone="info" title="Saving Claude Code's proposal as the answer…">
          {children}
        </Banner>
      );
    case "paused":
      return (
        <Banner tone="info" title="Paused — Claude Code will not answer this decision">
          <p>You stepped in, so Kodare will not save the proposal by itself. {suggestion}</p>
          {children}
        </Banner>
      );
    case "stopped":
      return (
        <Banner tone="warning" title="Claude Code's proposal was not saved automatically">
          <p>
            {visible(state.message)}. {suggestion}
          </p>
          {children}
        </Banner>
      );
    default:
      return (
        <Banner tone="info" title="Claude Code proposes an answer">
          <p>{suggestion}</p>
          {children}
        </Banner>
      );
  }
}

const NO_DRAFTS: DraftsStore = createDecisionDrafts({
  answer: () => Promise.reject(new Error("answering is not available here")),
});
const NO_AUTO = createStore<Pick<DecisionAutoState, "states" | "at">>(() => ({
  states: {},
  at: 0,
}));

function Section({
  title,
  className = "decision__section",
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={className} aria-labelledby={id}>
      <h3 id={id} className="decision__h">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Banner({
  tone,
  title,
  children,
}: {
  tone: "info" | "warning" | "danger" | "closed";
  title: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`decision__banner decision__banner--${tone}`}
      role={tone === "danger" || tone === "warning" ? "alert" : "status"}
    >
      <p className="decision__banner-title">{title}</p>
      {children}
    </div>
  );
}

function Related({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="decision__related-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Another decision: its id and (from the summary) title, a button when it can be opened. */
function DecisionLink({
  id,
  entries,
  open,
}: {
  id: string;
  entries: DecisionEntry[];
  open?: (id: string) => void;
}) {
  const e = entries.find((x) => x.id === id);
  const text = e?.title ? `${id} · ${visible(e.title)}` : id;
  const state = e ? statusText(e.status) : "not found";
  if (!e || !open)
    return (
      <span className="decision__link decision__link--text" title={state}>
        {text}
        {!e && " (not found)"}
      </span>
    );
  return (
    <button
      type="button"
      className="decision__link"
      title={`Open ${id} — ${state}`}
      onClick={() => open(id)}
    >
      {text}
    </button>
  );
}
