// One component for the Documents tab and the Decision Inbox window: it reads only the decisions
// store, and what it opens goes through `links`. All decision text is untrusted: plain fields are
// shown as text, Markdown fields inert (DecisionMarkdown.tsx).
import {
  useEffect,
  useId,
  useMemo,
  useSyncExternalStore,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { shortName, useAgent } from "../../state/agents";
import {
  archivedOf,
  decisionTitle,
  detailKey,
  viewFrom,
  type DecisionsStore,
  type DecisionView as View,
} from "../../state/decisions";
import type {
  DecisionDetail,
  DecisionEntry,
  DecisionFile,
  DecisionQuestion,
} from "../../ipc/types";
import { Button } from "../../ui/common/Button";
import { ErrorLine, FolderUnavailable, LoadFailed, Loading } from "../../ui/common/loadStates";
import { ItemLink } from "../../ui/common/ItemLink";
import type { MenuItem } from "../../ui/ContextMenu";
import { MenuButton } from "../../ui/MenuButton";
import { modalOpen } from "../../ui/Dialog";
import { copyWithNotice } from "../../ui/notify";
import { returnToRow } from "../../ui/rowFocus";
import { useLinkQuestion } from "../../ui/documents/linkQuestion";
import { announce } from "../../ui/announce";
import { useViewFocus } from "../../ui/documents/viewFocus";
import type { NoticeLevel } from "../../state/notices";
import { stampText } from "../../text/stamp";
import { AnswerForm, QUESTION_FOCUS } from "./AnswerForm";
import { AnswerHistory, Problems } from "./AnswerHistory";
import type { AnswerTelling, Told } from "./answerTelling";
import { createDecisionDrafts, type DraftsStore } from "./drafts";
import { DecisionMarkdown } from "../../ui/documents/markdown/DecisionMarkdown";
import { nextElsewhere, type Elsewhere } from "./nextDecision";
import { askQuestion, questionAsked } from "./tellQuestion";
import { LostAnswerBanner } from "./LostAnswerBanner";
import { QuestionCard, type TextLinks } from "./QuestionCard";
import {
  activeVersion,
  answerFor,
  fileStatusText,
  fullStatusText,
  isShort,
  projectPath,
  provenanceOf,
  statusText,
  visible,
  waitingAfter,
} from "./render";

export { statusText };

/** Without a member the matching text is shown but not clickable. */
export interface DecisionLinks extends Pick<TextLinks, "items"> {
  /** Relative to the project root; `line` is 1-based. */
  openFile?(path: string, line: number | null): void;
  openDecision?(id: string): void;
  /** The other open projects. */
  elsewhere?: Elsewhere;
  openHistory?(): void;
  /** http(s) / mailto, in the system browser (asked first, here). */
  openUrl?(url: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
  copy?(text: string): Promise<void>;
}

interface DecisionViewProps {
  projectId: string;
  decisionId: string;
  decisions: DecisionsStore;
  links?: DecisionLinks;
  /** Without it the view is read-only. */
  answering?: DecisionAnswering;
}

export interface DecisionAnswering {
  drafts: DraftsStore;
  telling?: AnswerTelling;
}

export function DecisionView({
  projectId,
  decisionId,
  decisions,
  links = {},
  answering,
}: DecisionViewProps) {
  const agent = useAgent(projectId);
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
  const question = useLinkQuestion(
    links.openUrl,
    links.notify,
    "Open a link from this decision?",
    (url) => (
      <>
        {agent.name} wrote it: {url}
      </>
    ),
  );
  const textLinks: TextLinks = {
    onExternalLink: question.ask,
    notify: links.notify,
    items: links.items,
  };
  // The titles of archived decisions named here are in the archive's list only.
  const named = detail?.kind === "loaded" ? relatedIds(detail.detail) : NONE;
  const wantsArchive =
    archived === undefined && named.some((id) => !entries.some((e) => e.id === id));
  const hasArchive = project?.kind === "ready" && project.summary.counts.archived > 0;
  useEffect(() => {
    if (wantsArchive && hasArchive) decisions.getState().loadArchived(projectId);
  }, [wantsArchive, hasArchive, decisions, projectId]);
  // To its first unanswered question, else to the view, which is named with the title.
  const root = useRef<HTMLDivElement>(null);
  const loaded = view.kind === "ready" && view.detail !== null;
  const open = view.kind === "ready" && view.entry.status === "pending";
  useViewFocus(loaded ? decisionId : null, () => {
    const el = root.current;
    const question = open ? el?.querySelector<HTMLElement>(FIRST_UNANSWERED) : null;
    question?.scrollIntoView({ block: "nearest" });
    if (questionAsked(projectId, decisionId) && question && view.kind === "ready") {
      const asks = question.closest<HTMLElement>("[data-question]")?.dataset.question;
      const prompt = view.detail?.decision?.questions.find((q) => q.id === asks)?.prompt ?? "";
      announce(visible(`${decisionTitle(decisionId, view.entry)}. ${prompt}`));
    }
    return question ?? el;
  });
  // To the decision's row in the Decisions tab or the Inbox, when one shows it.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || question.asking) return;
    if (returnToRow("decision", projectId, decisionId)) e.preventDefault();
  };
  return (
    <div
      ref={root}
      className="decision"
      data-view-place="page"
      aria-label={visible(decisionTitle(decisionId, view.kind === "ready" ? view.entry : null))}
      role="region"
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <Body
        view={view}
        projectId={projectId}
        decisionId={decisionId}
        entries={entries}
        archivedIds={archivedOf(archived).map((e) => e.id)}
        links={links}
        textLinks={textLinks}
        decisions={decisions}
        answering={answering}
        reload={() => {
          decisions.getState().reloadDetail(projectId, decisionId);
          return decisions.getState().fetchDetail(projectId, decisionId);
        }}
        retry={() => decisions.getState().reloadDetail(projectId, decisionId)}
      />
      {question.dialog}
    </div>
  );
}

const NONE: string[] = [];
const relatedIds = (d: DecisionDetail): string[] => [
  ...d.supersedes,
  ...d.supersededBy,
  ...d.related,
  ...d.referencedBy,
];

/** Its options' tab stop or its text field. */
const FIRST_UNANSWERED = [
  ".decision-q[data-unanswered] [tabindex='0']",
  ".decision-q[data-unanswered] .decision-q__textbox input",
  ".decision-q[data-unanswered] .decision-q__textbox textarea",
].join(", ");

interface BodyProps {
  view: View;
  projectId: string;
  decisionId: string;
  entries: DecisionEntry[];
  archivedIds: string[];
  links: DecisionLinks;
  textLinks: TextLinks;
  decisions: DecisionsStore;
  answering?: DecisionAnswering;
  reload(): Promise<DecisionDetail>;
  retry(): void;
}

function Body({ view, decisionId, retry, ...rest }: BodyProps) {
  switch (view.kind) {
    case "loading":
      return <Loading className="documents__note" />;
    case "missing":
      return (
        <p className="documents__note" role="status">
          This decision no longer exists
        </p>
      );
    case "unavailable":
      return (
        <FolderUnavailable
          folder="decisions"
          className="documents__note"
          why={view.unavailable}
          retry={() => rest.decisions.getState().refresh(rest.projectId)}
        />
      );
    case "error":
      return (
        <LoadFailed
          className="documents__note"
          what={decisionId}
          message={view.message}
          retry={retry}
        />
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
  archivedIds,
  links,
  textLinks,
  decisions,
  answering,
  projectId,
  reload,
}: Omit<BodyProps, "view" | "decisionId"> & {
  entry: DecisionEntry;
  detail: DecisionDetail | null;
  error: string | null;
}) {
  const agent = useAgent(projectId);
  const closed = entry.status === "withdrawn" || entry.status === "superseded";
  const f = detail?.decision ?? null;
  const title = detail?.title ?? entry.title;
  const created = detail?.createdAt ?? entry.createdAt;
  const blocked = detail?.blockedTasks ?? entry.blockedTasks;
  const raisedBy = f?.context.task_id;
  const draft = useStore(
    answering?.drafts ?? NO_DRAFTS,
    (s) => s.drafts[detailKey(projectId, entry.id)] ?? null,
  );
  const justSaved = draft?.phase === "saved";
  // A pending decision's questions, or an answered one's while a correction is open.
  const formMode =
    !answering || !f || !detail
      ? null
      : detail.status === "pending"
        ? "answer"
        : detail.status === "answered" && !detail.archived
          ? (draft?.mode ?? null)
          : null;
  const items = links.items;
  return (
    <article
      className={`decision__doc${f?.questions.some(hasPreviews) ? " decision__doc--wide" : ""}`}
    >
      <header className="decision__top">
        {/* No text in a span: WebKitGTK gives a screen reader none of one that a flex row makes a box. */}
        <div className="decision__first">
          <div className="decision__id">{entry.id}</div>
          <State agent={agent.name} entry={entry} detail={detail} justSaved={justSaved} />
          <More id={entry.id} links={links} />
        </div>
        <h2 className="decision__title">{title !== null ? visible(title) : entry.id}</h2>
        <p className="decision__facts">
          {blocked.length > 0 && (
            <span>
              {closed || entry.status === "answered" ? "Was blocking" : "Blocks"}{" "}
              {blocked.map((t, i) => (
                <span key={t}>
                  {i > 0 && ", "}
                  <ItemLink name={t} items={items} />
                </span>
              ))}
            </span>
          )}
          {raisedBy && !blocked.includes(raisedBy) && (
            <span>
              Raised by <ItemLink name={raisedBy} items={items} />
            </span>
          )}
          {created && <span>Asked {stampText(created)}</span>}
        </p>
        {detail && formMode === null && (
          <Answered projectId={projectId} detail={detail} telling={answering?.telling} />
        )}
        <div className="decision__actions">
          {detail && !closed && entry.status !== "invalid" && answering && (
            <CorrectButton projectId={projectId} detail={detail} drafts={answering.drafts} />
          )}
          <NextOpen
            entry={entry}
            entries={entries}
            justSaved={justSaved}
            open={links.openDecision}
            projectId={projectId}
            decisions={decisions}
            elsewhere={links.elsewhere}
          />
          {links.elsewhere?.back && <WayBackButton back={links.elsewhere.back} />}
        </div>
      </header>

      {error !== null && (
        <ErrorLine className="decision__banner decision__banner--danger">
          Could not read the latest version: {error} <Button onClick={retry}>Try again</Button>
        </ErrorLine>
      )}
      {detail === null ? (
        <Loading className="documents__note" />
      ) : (
        <Content
          key={detail.id}
          detail={detail}
          archivedIds={archivedIds}
          links={links}
          textLinks={textLinks}
          projectId={projectId}
          answering={answering}
          formMode={formMode}
          reload={reload}
        />
      )}
    </article>
  );
}

const hasPreviews = (q: DecisionQuestion): boolean =>
  q.type !== "text" && q.options.some((o) => "preview" in o && o.preview !== undefined);

function State({
  agent,
  entry,
  detail,
  justSaved,
}: {
  agent: string;
  entry: DecisionEntry;
  detail: DecisionDetail | null;
  justSaved: boolean;
}) {
  const [tone, text] = ((): [string, string] => {
    if (justSaved) return ["answered", "Answered"];
    switch (entry.status) {
      case "pending":
        return (detail?.priority ?? entry.priority) === "blocking"
          ? ["blocking", "! Blocking"]
          : ["open", "Open"];
      case "answered": {
        const version = entry.activeVersion ?? 1;
        return ["answered", version > 1 ? `Answered · version ${version}` : "Answered"];
      }
      case "invalid":
        return ["invalid", "Invalid file"];
      default:
        return ["closed", fullStatusText(entry.status, detail?.was ?? entry.was, agent)];
    }
  })();
  return <div className={`decision__state decision__state--${tone}`}>{text}</div>;
}

function More({ id, links }: { id: string; links: DecisionLinks }) {
  const items: MenuItem[] = [];
  if (links.copy) items.push({ label: "Copy ID", onSelect: () => copyWithNotice(links, id, id) });
  if (links.openHistory) items.push({ label: "All decisions", onSelect: links.openHistory });
  if (items.length === 0) return null;
  return (
    <MenuButton
      kind="icon"
      className="decision__more"
      aria-label="More for this decision"
      title="More"
      menu="Decision"
      items={items}
    >
      ⋯
    </MenuButton>
  );
}

const TOLD_TEXT: Record<Told, (agent: string) => string> = {
  waiting: (agent) => `${agent} has not been told yet`,
  told: (agent) => `${agent} has been told`,
  skipped: (agent) => `${agent} was not told: you skipped it`,
  willBe: (agent) => `Kodare tells ${agent} as soon as it can`,
};
const NEVER = () => () => undefined;

/** When and how it was answered, and what the agent knows of it. */
function Answered({
  projectId,
  detail,
  telling,
}: {
  projectId: string;
  detail: DecisionDetail;
  telling?: AnswerTelling;
}) {
  const agent = useAgent(projectId);
  const active = activeVersion(detail);
  const by = active ? provenanceOf(detail, active) : null;
  const used = detail.used?.current ? detail.used.used : null;
  // An answer from elsewhere is not told: the agent reads it in the files.
  const follows =
    telling !== undefined &&
    agent.abilities.told &&
    active !== null &&
    by === "kodare" &&
    !used &&
    !detail.archived &&
    detail.status === "answered";
  const when = active?.answeredAt ?? active?.answer?.answered_at ?? null;
  const told = useSyncExternalStore(telling?.subscribe ?? NEVER, () =>
    follows
      ? telling.of(projectId, { id: detail.id, version: active.version, answeredAt: when })
      : null,
  );
  if (!active) return null;
  const how =
    by === "chat"
      ? " in the chat"
      : by !== "kodare"
        ? ", not in Kodare on this computer"
        : active.answeredBy === "claude_auto"
          ? ` automatically by ${agent.name}`
          : "";
  return (
    <p className="decision__facts">
      <span>
        Answered {stampText(when)}
        {how}
      </span>
      <span role="status">
        {used
          ? `Used by ${agent.name} ${stampText(used.used_at)}`
          : told && TOLD_TEXT[told](agent.name)}
      </span>
    </p>
  );
}

/** Hidden while a correction is open (its Cancel is in the form). */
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
  // An archived decision is read-only: reconsidering it is a new decision.
  if (detail.status !== "answered" || detail.archived || correcting || !detail.decision)
    return null;
  return (
    <Button
      className="decision__correct"
      onClick={(e) => {
        drafts.getState().start(projectId, detail, "correct");
        const doc = e.currentTarget.closest(".decision");
        setTimeout(() => {
          if (!modalOpen())
            doc
              ?.querySelector<HTMLElement>(".decision-form .decision-q")
              ?.querySelector<HTMLElement>(QUESTION_FOCUS)
              ?.focus();
        }, 0);
      }}
    >
      Correct answer…
    </Button>
  );
}

/**
 * Shown on a decision that is no longer open, also one just saved here before the watcher shows it.
 * AnswerForm focuses it after a save.
 */
function NextOpen({
  entry,
  entries,
  justSaved,
  open,
  projectId,
  decisions,
  elsewhere,
}: {
  entry: DecisionEntry;
  entries: DecisionEntry[];
  justSaved: boolean;
  open?: (id: string) => void;
  projectId: string;
  decisions: DecisionsStore;
  elsewhere?: Elsewhere;
}) {
  // Read again when any project's decisions change.
  useStore(decisions, (s) => s.byProject);
  if (!open || (entry.status === "pending" && !justSaved)) return null;
  const waiting = waitingAfter(entries, entry.id);
  const next = waiting[0];
  const other =
    !next && elsewhere
      ? nextElsewhere(decisions.getState(), elsewhere.projects(), projectId)
      : null;
  if (other)
    return (
      <Button
        kind={justSaved ? "primary" : "normal"}
        className="decision__next-button"
        title={`Open ${visible(decisionTitle(other.entry.id, other.entry))} in ${visible(other.project.name)}`}
        onClick={() => {
          askQuestion(other.project.id, other.entry.id);
          elsewhere!.open(other.project.id, other.entry.id);
        }}
      >
        Next open decision in {visible(other.project.name)} ({other.left} left)
      </Button>
    );
  if (!next)
    return justSaved ? (
      <span className="decision__next-none" role="status">
        No other open decision
      </span>
    ) : null;
  return (
    <Button
      kind={justSaved ? "primary" : "normal"}
      className="decision__next-button"
      title={`Open ${visible(decisionTitle(next.id, next))}`}
      onClick={() => {
        askQuestion(projectId, next.id);
        open(next.id);
      }}
    >
      Next open decision ({waiting.length} left)
    </Button>
  );
}

function WayBackButton({ back }: { back: NonNullable<Elsewhere["back"]> }) {
  const from = useStore(back.store, (s) => (s.inView ? s.from : null));
  if (!from) return null;
  return (
    <Button className="decision__back-button" onClick={back.go}>
      Back to {visible(from.name)}
    </Button>
  );
}

function Content({
  detail,
  archivedIds,
  links,
  textLinks,
  projectId,
  answering,
  formMode,
  reload,
}: {
  detail: DecisionDetail;
  archivedIds: string[];
  links: DecisionLinks;
  textLinks: TextLinks;
  projectId: string;
  answering?: DecisionAnswering;
  formMode: "answer" | "correct" | null;
  reload(): Promise<DecisionDetail>;
}) {
  const agent = useAgent(projectId);
  const f = detail.decision;
  const active = activeVersion(detail);
  const closure = detail.closure?.closure ?? null;
  const incomplete = detail.files.filter((x) => x.status === "incomplete");
  const withProblems = detail.files.filter(
    (x) => x.problems.length > 0 || x.status === "invalid" || x.status === "orphan",
  );
  const missing = new Set(detail.warnings.map((w) => w.id));
  const names = (ids: string[]) =>
    ids.map((id) => (
      <span key={id} className="decision__named">
        <ItemLink name={id} items={missing.has(id) ? undefined : links.items} />
        {missing.has(id) ? " (not found)" : archivedIds.includes(id) ? " (archived)" : ""}
      </span>
    ));
  const related: [string, string[]][] = (
    [
      ["Replaces", detail.supersedes],
      // Told at the top of a superseded one.
      ["Replaced by", detail.status === "superseded" ? [] : detail.supersededBy],
      ["See also", detail.related],
      ["Mentioned by", detail.referencedBy],
    ] satisfies [string, string[]][]
  ).filter(([, ids]) => ids.length > 0);
  const history = detail.answers.length > 0 && tellsMore(detail) && (
    <Fold
      title={`Answer history (${detail.answers.length} version${detail.answers.length === 1 ? "" : "s"})`}
      open={detail.answers.length === 1 || detail.answers.some((a) => a.state === "invalid")}
    >
      <AnswerHistory projectId={projectId} detail={detail} links={textLinks} />
    </Fold>
  );
  const asks = detail.status === "pending" || detail.status === "invalid";
  return (
    <>
      {detail.archived && <Banner tone="closed" title="Archived — read-only" />}
      {detail.status === "withdrawn" && (
        <Banner
          tone="closed"
          title={`Withdrawn by ${agent.name}${closure ? ` ${stampText(closure.closed_at)}` : ""}`}
        >
          {closure?.reason && <DecisionMarkdown text={closure.reason} {...textLinks} />}
        </Banner>
      )}
      {detail.status === "superseded" && (
        <Banner tone="closed" title="Superseded">
          <p>Replaced by {names(detail.supersededBy)}</p>
          {closure?.reason && <DecisionMarkdown text={closure.reason} {...textLinks} />}
        </Banner>
      )}
      {detail.status === "invalid" && (
        <Banner tone="danger" title="This decision's files are not valid">
          <p>Ask {agent.name} to fix the files listed below.</p>
        </Banner>
      )}
      {detail.editedAfterSeen && (
        <Banner tone="warning" title="Changed after Kodare first showed it">
          <p>Read it again before you answer.</p>
        </Banner>
      )}
      <LostAnswerBanner detail={detail} />
      {incomplete.length > 0 && (
        <p className="decision__banner" role="status">
          {incomplete.map((x) => visible(x.name)).join(", ")}{" "}
          {incomplete.length === 1 ? "is" : "are"} being written
        </p>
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

      {f && asks && (
        <Section title={`Why ${shortName(agent)} asks`} className="decision__why">
          <DecisionMarkdown text={f.context.why_human_input} {...textLinks} />
        </Section>
      )}
      {(f || related.length > 0) && (
        <Fold
          // Folded again once it is answered: then the answer comes first.
          key={String(asks)}
          title={f ? "Background and impact" : "Related decisions"}
          open={
            !f ||
            (asks &&
              isShort(
                [f.context.description, f.context.impact, f.context.alternatives ?? ""],
                f.context.files.length + related.length,
              ))
          }
        >
          {f && (
            <>
              {!asks && (
                <Part title={`Why ${shortName(agent)} asked`}>
                  <DecisionMarkdown text={f.context.why_human_input} {...textLinks} />
                </Part>
              )}
              <Part title="Background">
                <DecisionMarkdown text={f.context.description} {...textLinks} />
              </Part>
              <Part title="Impact">
                <DecisionMarkdown text={f.context.impact} {...textLinks} />
              </Part>
              {f.context.alternatives && (
                <Part title="Dropped alternatives">
                  <DecisionMarkdown text={f.context.alternatives} {...textLinks} />
                </Part>
              )}
              {f.context.files.length > 0 && (
                <Part title="Files">
                  <Files detail={detail} files={f.context.files} openFile={links.openFile} />
                </Part>
              )}
            </>
          )}
          {related.length > 0 && (
            <Part title={f ? "Related decisions" : null}>
              <dl className="decision__related">
                {related.map(([label, ids]) => (
                  <div key={label} className="decision__related-row">
                    <dt>{label}</dt>
                    <dd>{names(ids)}</dd>
                  </div>
                ))}
              </dl>
            </Part>
          )}
        </Fold>
      )}

      {formMode !== null && history}
      {f && (
        <div className="decision__questions">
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
                projectId={projectId}
                key={q.id}
                decision={f}
                question={q}
                index={i}
                answer={answerFor(active, q.id)}
                answered={active !== null}
                links={textLinks}
              />
            ))
          )}
        </div>
      )}
      {formMode === null && history}
    </>
  );
}

/** Whether the versions say something that the answer above does not. */
function tellsMore(detail: DecisionDetail): boolean {
  const [only, ...rest] = detail.answers;
  return (
    rest.length > 0 ||
    !only ||
    only.state === "invalid" ||
    provenanceOf(detail, only) !== "kodare" ||
    only.answer?.note !== undefined
  );
}

function Files({
  detail,
  files,
  openFile,
}: {
  detail: DecisionDetail;
  files: DecisionFile["context"]["files"];
  openFile: DecisionLinks["openFile"];
}) {
  return (
    <ul className="decision__files">
      {files.map((file, i) => {
        const missing = detail.missingFiles.includes(file.path);
        const where = `${visible(file.path)}${file.line !== undefined ? `:${file.line}` : ""}`;
        return (
          <li key={i}>
            {missing || !openFile || !projectPath(file.path) ? (
              <code className="decision__file decision__file--text">{where}</code>
            ) : (
              <button
                type="button"
                className="decision__file"
                title={`Open ${where} in Documents`}
                onClick={() => openFile(file.path, file.line ?? null)}
              >
                {where}
              </button>
            )}
            {missing && <span className="decision__missing"> — not found</span>}
            {file.note && <span className="decision__file-note"> — {visible(file.note)}</span>}
          </li>
        );
      })}
    </ul>
  );
}

const NO_DRAFTS: DraftsStore = createDecisionDrafts({
  answer: () => Promise.reject(new Error("answering is not available here")),
});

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
  children?: ReactNode;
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

function Fold({ title, open, children }: { title: string; open: boolean; children: ReactNode }) {
  // As it is when the decision opens; from then on it is the user's.
  const [first] = useState(open);
  return (
    <details className="decision__fold" open={first}>
      <summary>{title}</summary>
      <div className="decision__folded">{children}</div>
    </details>
  );
}

function Part({ title, children }: { title: string | null; children: ReactNode }) {
  return (
    <div>
      {title !== null && <h4 className="decision__h">{title}</h4>}
      {children}
    </div>
  );
}
