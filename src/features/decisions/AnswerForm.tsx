// A recommendation is filled in only by the user's click, and only where nothing is chosen yet;
// every answer goes through Review and the confirmation. A correction may come after Claude acted
// on the earlier answer, which stays in History.
import { toIpcError } from "../../ipc/errors";
import { shortName, useAgent } from "../../state/agents";
import { commandKey } from "../../state/platform";
import { keyText } from "../../state/shortcuts";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  useState,
} from "react";
import { useStore } from "zustand";
import type { AgentInfo, DecisionDetail, DecisionProblem } from "../../ipc/types";
import { detailKey } from "../../state/decisions";
import { Button } from "../../ui/common/Button";
import { announce } from "../../ui/announce";
import { DialogCard } from "../../ui/common/DialogCard";
import {
  answerWords,
  checkForm,
  checkNote,
  idRecord,
  own,
  recommendable,
  toAnswers,
  valueOf,
  withRecommendations,
  type QuestionValue,
} from "./answerRules";
import { DecisionMarkdown } from "../../ui/documents/markdown/DecisionMarkdown";
import { freshDraft, type Draft, type DraftFailure, type DraftsStore } from "./drafts";
import { QuestionCard, type TextLinks } from "./QuestionCard";
import { activeVersion, visible } from "./render";

interface AnswerFormProps {
  projectId: string;
  detail: DecisionDetail;
  drafts: DraftsStore;
  mode: Draft["mode"];
  links: TextLinks;
  /** As it is now (Refresh after a failed save). */
  reload(): Promise<DecisionDetail>;
}

/** In question section `s`: its options' tab stop, else its text field. */
export const QUESTION_FOCUS =
  "[role='radiogroup'] [tabindex='0'], fieldset [tabindex='0'], .decision-q__textbox input, .decision-q__textbox textarea";

export function AnswerForm({ projectId, detail, drafts, mode, links, reload }: AnswerFormProps) {
  const f = detail.decision!;
  const agent = useAgent(projectId);
  const key = detailKey(projectId, detail.id);
  /** Why the latest version could not be read. */
  const [unread, setUnread] = useState<string | null>(null);
  const stored = useStore(drafts, (s) => s.drafts[key]);
  const fresh = useMemo(() => freshDraft(detail, mode), [detail, mode]);
  const draft = stored ?? fresh;
  const root = useRef<HTMLDivElement>(null);
  const noteId = useId();
  const saved = draft?.saved ?? null;
  const savedText =
    saved &&
    (draft?.mode === "correct" ? `Answer corrected — version ${saved.version}` : "Answer saved");
  // The form may go in the same moment, so its own banner is not what tells it.
  useEffect(() => {
    if (savedText) announce(savedText);
  }, [savedText]);
  // A saved answer the decision now shows (its version is the active one): the draft is done.
  const activeNow = activeVersion(detail)?.version ?? null;
  useEffect(() => {
    if (saved && activeNow !== null && activeNow >= saved.version)
      drafts.getState().discard(projectId, detail.id);
  }, [saved, activeNow, drafts, projectId, detail.id]);
  if (!draft) return null;

  const form = checkForm(f, draft.values);
  const noteProblem = draft.mode === "correct" ? checkNote(draft.note) : null;
  const locked = draft.phase === "saving" || draft.phase === "saved";
  const last = f.questions.length - 1;
  const problems =
    draft.failure?.kind === "invalid"
      ? problemsByQuestion(detail, draft, draft.failure.problems)
      : null;

  const st = () => drafts.getState();
  const begin = () => st().start(projectId, detail, draft.mode);
  const change = (qid: string, value: QuestionValue) => {
    begin();
    st().update(projectId, detail.id, (d) => {
      const values = idRecord(d.values);
      values[qid] = value;
      return { values };
    });
  };
  const focusQuestion = (i: number) => {
    const s = root.current?.querySelectorAll<HTMLElement>(".decision-q")[i];
    s?.querySelector<HTMLElement>(QUESTION_FOCUS)?.focus();
  };
  const focusReview = () =>
    root.current?.querySelector<HTMLElement>(".decision-form__review")?.focus();
  /**
   * The confirmation when complete; otherwise the missing questions are marked and the first one
   * focused.
   */
  const review = () => {
    if (locked) return;
    begin();
    if (st().confirm(projectId, detail)) return;
    const d = st().drafts[key];
    const checks = d ? checkForm(f, d.values).checks : form.checks;
    const i = checks.findIndex((c) => c.error !== null || c.missing !== null);
    if (i >= 0) focusQuestion(i);
    else root.current?.querySelector<HTMLElement>(".decision-form__note textarea")?.focus();
  };
  const next = (i: number, how: "enter" | "space") => {
    const d = st().drafts[key] ?? draft;
    const complete = checkForm(f, d.values).ok;
    if (how === "enter" && (i === last || complete)) review();
    else if (i < last) focusQuestion(i + 1);
    else focusReview();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" && commandKey(e) && !e.defaultPrevented) {
      e.preventDefault();
      review();
    }
  };
  const remaining = form.missing + form.errors + (noteProblem ? 1 : 0);
  // Nothing chosen yet, and the recommendation fits.
  const fillable = locked || f.questions.length < 2 ? [] : recommendable(f, draft.values);
  const useRecommendations = () => {
    if (locked) return;
    begin();
    st().update(projectId, detail.id, (d) => ({ values: withRecommendations(f, d.values) }));
    // On to what is left: the first question still missing, else Review.
    setTimeout(() => {
      const d = st().drafts[key];
      const checks = d ? checkForm(f, d.values).checks : [];
      const i = checks.findIndex((c) => c.missing !== null || c.error !== null);
      if (i >= 0) focusQuestion(i);
      else focusReview();
    }, 0);
  };
  const correcting = draft.mode === "correct";
  const active = activeVersion(detail);
  const changedSince =
    !locked &&
    stored !== undefined &&
    (detail.sha256 !== draft.expected.decisionSha256 ||
      (active?.version ?? null) !== draft.expected.activeVersion);

  return (
    <div
      ref={root}
      className={`decision-form${locked ? " decision-form--locked" : ""}`}
      onKeyDown={onKeyDown}
      aria-busy={draft.phase === "saving" || undefined}
    >
      {correcting && !saved && (
        <div className="decision__banner decision__banner--info decision-form__mode" role="status">
          <p className="decision__banner-title">
            Correcting your answer — version {(draft.expected.activeVersion ?? 0) + 1}
          </p>
          <Button
            disabled={locked}
            onClick={(e) => {
              // This button goes with the form.
              const view = e.currentTarget.closest(".decision");
              st().discard(projectId, detail.id);
              setTimeout(() => view?.querySelector<HTMLElement>(".decision__correct")?.focus(), 0);
            }}
          >
            Cancel correction
          </Button>
        </div>
      )}
      {changedSince && (
        <div className="decision__banner decision__banner--warning" role="alert">
          <p className="decision__banner-title">Changed while you were answering</p>
          <p>
            {detail.sha256 !== draft.expected.decisionSha256
              ? "Read the decision again; your input is kept."
              : "The answer files changed; your input is kept."}
          </p>
          <Button
            onClick={() =>
              void reload().then(
                (d) => {
                  setUnread(null);
                  st().rebase(projectId, d);
                  setTimeout(() => focusQuestion(0), 0);
                },
                (e: unknown) => setUnread(toIpcError(e).message),
              )
            }
          >
            Use the latest version
          </Button>
          {unread !== null && <p>Could not read it: {visible(unread)}</p>}
        </div>
      )}
      {f.questions.map((q, i) => (
        <QuestionCard
          projectId={projectId}
          key={q.id}
          decision={f}
          question={q}
          index={i}
          answer={null}
          answered={false}
          links={links}
          edit={{
            value: valueOf(draft.values, q),
            check: form.checks[i]!,
            tried: draft.tried,
            locked,
            onChange: (v) => change(q.id, v),
            onNext: (how) => next(i, how),
            problems: own(problems?.byQuestion, q.id),
          }}
        />
      ))}
      {correcting && (
        <label className="decision-form__note">
          <span className="decision-q__field-label" id={noteId}>
            Reason (optional)
          </span>
          <textarea
            className="decision-q__input decision-q__textarea"
            rows={2}
            value={draft.note}
            disabled={locked}
            aria-invalid={noteProblem ? true : undefined}
            onChange={(e) => {
              begin();
              st().update(projectId, detail.id, () => ({ note: e.target.value }));
            }}
          />
          {noteProblem && <span className="decision-q__msg">{noteProblem}</span>}
        </label>
      )}
      {problems && (
        <div className="decision__banner decision__banner--danger" role="alert">
          <p className="decision__banner-title">Nothing was saved: the answer is not valid</p>
          {problems.general.length > 0 && (
            <ul className="decision-q__problems">
              {problems.general.map((p, i) => (
                <li key={i}>{visible(p)}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {saved ? (
        <div className="decision__banner decision__banner--success">
          <p className="decision__banner-title">{savedText}</p>
        </div>
      ) : (
        <div className="decision-form__footer">
          {/* Operable while questions are missing: a click marks them and focuses the first. The
             main button once none is. */}
          <Button
            kind={remaining > 0 ? "normal" : "primary"}
            className="decision-form__review"
            disabled={locked}
            aria-describedby={`${noteId}-status`}
            aria-keyshortcuts="Control+Enter"
            title={KEY_HINT}
            onClick={review}
          >
            {draft.phase === "saving"
              ? "Saving…"
              : correcting
                ? "Review correction…"
                : "Review answer…"}
          </Button>
          {/* The button is described by the text inside: WebKitGTK finds none in a live region. */}
          <div className="decision-form__status" role="status">
            <span id={`${noteId}-status`}>
              {locked ? "" : statusText(form.missing, form.errors + (noteProblem ? 1 : 0))}
            </span>
          </div>
          {fillable.length > 0 && (
            <Button
              className="decision-form__use-all"
              title={`Chooses what ${shortName(agent)} recommends where you have not chosen. Nothing is saved yet.`}
              onClick={useRecommendations}
            >
              Use all recommendations
            </Button>
          )}
        </div>
      )}
      {(draft.phase === "confirm" || draft.phase === "saving") && (
        <Confirmation
          agent={agent}
          detail={detail}
          draft={draft}
          saving={draft.phase === "saving"}
          onSave={() => {
            // Saved, the form's inputs go: the focus stays in the decision's view, so Esc still
            // leads back to the list and a screen reader stays in place.
            const view = root.current?.closest<HTMLElement>(".decision") ?? null;
            void st()
              .save(projectId, detail)
              .then((outcome) => {
                if (outcome?.kind !== "answered") return;
                // After the dialog has gone: it gives the focus back to what is no longer there.
                setTimeout(() => {
                  if (!view?.isConnected) return;
                  const at = document.activeElement;
                  if (at && at !== document.body && view.contains(at)) return;
                  const next =
                    view.querySelector<HTMLElement>(".decision__next-button") ??
                    view.querySelector<HTMLElement>(".decision__back-button");
                  (next ?? view).focus({ preventScroll: true });
                  // The state, whether Claude Code knows, and the way on are at the top.
                  view.scrollTop = 0;
                }, 0);
              });
          }}
          onBack={() => {
            st().back(projectId, detail.id);
            setTimeout(focusReview, 0);
          }}
        />
      )}
      {draft.failure && draft.failure.kind !== "invalid" && (
        <FailureDialog
          failure={draft.failure}
          onClose={() => {
            st().back(projectId, detail.id);
            setTimeout(focusReview, 0);
          }}
          onRefresh={() =>
            void reload().then(
              (d) => {
                st().rebase(projectId, d);
                setTimeout(() => focusQuestion(0), 0);
              },
              () => st().back(projectId, detail.id),
            )
          }
        />
      )}
    </div>
  );
}

const KEY_HINT = keyText(
  "↑↓ choose · 1–9 pick · Enter next · Tab question · Mod+Enter review · Esc back",
);

/** Never that it is ready or answered: that is said once it is saved. */
function statusText(missing: number, errors: number): string {
  const parts: string[] = [];
  if (missing > 0) parts.push(`${missing} question${missing === 1 ? "" : "s"} left`);
  if (errors > 0) parts.push(`${errors} to fix`);
  parts.push("Not saved yet");
  return parts.join(" · ");
}

const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

function Confirmation({
  detail,
  draft,
  saving,
  onSave,
  onBack,
  agent,
}: {
  agent: AgentInfo;
  detail: DecisionDetail;
  draft: Draft;
  saving: boolean;
  onSave(): void;
  onBack(): void;
}) {
  const f = detail.decision!;
  const answers = toAnswers(f, draft.values);
  const correcting = draft.mode === "correct";
  const rows = f.questions.map((q) => {
    const a = answers.find((x) => x.question_id === q.id);
    return {
      id: q.id,
      prompt: visible(q.prompt),
      words: visible(answerWords(q, a)),
      none: !a?.option_ids && a?.other_text === undefined && a?.text === undefined,
      comment: a?.comment === undefined ? null : `Comment: ${visible(a.comment)}`,
    };
  });
  const after = correcting
    ? `${agent.name} may already have acted on the earlier answer.`
    : `${agent.abilities.told ? `${agent.name} gets it at once. ` : ""}You can correct it later.`;
  const spoken = rows
    .flatMap((r) => [
      `${r.prompt} ${sentence(r.words)}`,
      ...(r.comment ? [sentence(r.comment)] : []),
    ])
    .concat(
      correcting && draft.note.trim() !== ""
        ? sentence(`Reason: ${visible(draft.note.trim())}`)
        : [],
      after,
    )
    .join(" ");
  return (
    <DialogCard
      modal
      spoken={spoken}
      tone={correcting ? "warning" : "info"}
      label={correcting ? "Save the corrected answer" : "Save your answer"}
      title={correcting ? "Save the corrected answer?" : "Save your answer?"}
      onEscape={() => !saving && onBack()}
      className="decision-confirm"
      actions={
        <>
          <Button kind="primary" autoFocus={!correcting} disabled={saving} onClick={onSave}>
            {saving ? "Saving…" : "Save answer"}
          </Button>
          <Button autoFocus={correcting} disabled={saving} onClick={onBack}>
            {correcting ? "Cancel" : "Back"}
          </Button>
        </>
      }
    >
      <dl className="decision-confirm__list">
        {rows.map((r) => (
          <div key={r.id} className="decision-confirm__row">
            <dt>{r.prompt}</dt>
            <dd>
              <div className={r.none ? "decision-confirm__none" : undefined}>{r.words}</div>
              {r.comment && <div className="decision-confirm__comment">{r.comment}</div>}
            </dd>
          </div>
        ))}
      </dl>
      {correcting && draft.note.trim() !== "" && (
        <div className="decision-confirm__reason">
          <span className="decision-q__comment-label">Reason: </span>
          <DecisionMarkdown text={draft.note} />
        </div>
      )}
      <p>{after}</p>
    </DialogCard>
  );
}

const FAILURE_TITLE: Record<Exclude<DraftFailure["kind"], "invalid">, string> = {
  changed: "The decision changed outside Kodare",
  answeredMeanwhile: "This decision was answered meanwhile",
  correctedMeanwhile: "The answer was corrected meanwhile",
  gate: "Kodare may not write in this AI workspace now",
  notAnswerable: "This decision cannot be answered",
  io: "The answer could not be saved",
  error: "The answer could not be saved",
};

function FailureDialog({
  failure,
  onClose,
  onRefresh,
}: {
  failure: Exclude<DraftFailure, { kind: "invalid" }>;
  onClose(): void;
  onRefresh(): void;
}) {
  const reloadable =
    failure.kind === "changed" ||
    failure.kind === "answeredMeanwhile" ||
    failure.kind === "correctedMeanwhile";
  let advice: ReactNode;
  switch (failure.kind) {
    case "changed":
      advice = "Nothing was saved; your input is kept. Refresh, check your answer and save again.";
      break;
    case "answeredMeanwhile":
    case "correctedMeanwhile":
      advice = "Nothing was saved; your input is kept. Refresh, then save it as a correction.";
      break;
    case "gate":
      advice =
        "Nothing was saved; your input is kept. Check the AI workspace in Settings › Project.";
      break;
    case "notAnswerable":
      advice = "Nothing was saved.";
      break;
    default:
      advice = "Nothing was saved; your input is kept. Try again.";
  }
  return (
    <DialogCard
      modal
      tone="warning"
      title={FAILURE_TITLE[failure.kind]}
      onEscape={onClose}
      actions={
        reloadable ? (
          <>
            <Button kind="primary" autoFocus onClick={onRefresh}>
              Refresh
            </Button>
            <Button onClick={onClose}>Close</Button>
          </>
        ) : (
          <Button kind="primary" autoFocus onClick={onClose}>
            OK
          </Button>
        )
      }
    >
      <p>{advice}</p>
      <p className="decision-confirm__detail">{visible(failure.message)}</p>
    </DialogCard>
  );
}

/** By the answer entry the path names; and the rest. */
function problemsByQuestion(detail: DecisionDetail, draft: Draft, problems: DecisionProblem[]) {
  const sent = toAnswers(detail.decision!, draft.values);
  const byQuestion: Record<string, string[]> = idRecord();
  const general: string[] = [];
  for (const p of problems) {
    const m = /^answers\[(\d+)\]/.exec(p.path);
    const qid = m ? sent[Number(m[1])]?.question_id : undefined;
    if (qid) (own(byQuestion, qid) ?? (byQuestion[qid] = [])).push(p.message);
    else general.push(p.path ? `${p.path}: ${p.message}` : p.message);
  }
  return { byQuestion, general };
}
