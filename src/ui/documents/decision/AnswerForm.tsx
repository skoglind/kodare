// The answer form (T-M7-04; REQ-DEC-04..06, -16, -18; AC-M7-05, -06, -09, -10; D-163, D-164, D-165): every question
// of a decision answered in one form — the question cards with working inputs (QuestionCard.tsx) — then Review, a
// confirmation that says answers are kept, and one `decision_answer`. A correction (D-163) is the same form
// pre-filled with the active answer, an optional reason, and a confirmation that Claude may already have acted on the
// earlier answer, which stays in History.
//
// Keys (besides each question's own, QuestionCard.tsx): Tab / Shift+Tab move between the questions and their fields;
// Enter on the last question — or anywhere once every required question is answered — opens the confirmation, as
// does Ctrl+Enter anywhere (also in a multi-line field); in the confirmation "Save answer" (focused; Cancel for a
// correction) or Esc / Back. A failed save says why in a DialogCard (warning: the decision changed, the gate, …); the
// input is kept and Reload takes the decision as it is now.
//
// Drafts live in the drafts store (drafts.ts): a tab switch keeps them.
//
// T-INV-48: "Use Claude's recommendations for the unanswered questions" above the first card (WB-43, DEC-000014
// `use_rec`) fills only the questions with nothing chosen yet, on the user's click — nothing is chosen before it
// (REQ-DEC-05) — and the answer still goes through Review and the confirmation. "Review answer…" stays operable while
// questions are missing (`aria-disabled`): a click marks them and focuses the first, and the status line names them as
// buttons that focus each (WB-42). The key hint folds behind "?" in a narrow form (WB-45). After a save the focus goes
// to the view's "Next waiting decision" when there is one (WB-25, DecisionView.tsx).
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
import type { DecisionDetail, DecisionProblem } from "../../../ipc/types";
import { detailKey } from "../../../state/decisions";
import { DialogButton, DialogCard } from "../../common/DialogCard";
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
import { DecisionMarkdown } from "./DecisionMarkdown";
import { freshDraft, type Draft, type DraftFailure, type DraftsStore } from "./drafts";
import { QuestionCard, type TextLinks } from "./QuestionCard";
import { activeVersion, visible } from "./render";

export interface AnswerFormProps {
  projectId: string;
  detail: DecisionDetail;
  drafts: DraftsStore;
  mode: Draft["mode"];
  links: TextLinks;
  /** The decision as it is now (Reload after a failed save). */
  reload(): Promise<DecisionDetail>;
}

/** Where the focus goes in question section `s`: its options' tab stop, else its text field. */
const QUESTION_FOCUS =
  "[role='radiogroup'] [tabindex='0'], [role='group'] [tabindex='0'], .decision-q__textbox input, .decision-q__textbox textarea";

export function AnswerForm({ projectId, detail, drafts, mode, links, reload }: AnswerFormProps) {
  const f = detail.decision!;
  const key = detailKey(projectId, detail.id);
  const stored = useStore(drafts, (s) => s.drafts[key]);
  const fresh = useMemo(() => freshDraft(detail, mode), [detail, mode]);
  const draft = stored ?? fresh;
  const root = useRef<HTMLDivElement>(null);
  const noteId = useId();
  /** The key hint unfolded ("?", narrow forms). */
  const [keysShown, setKeysShown] = useState(false);
  const saved = draft?.saved ?? null;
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
  /** Review: the confirmation when complete; otherwise the missing questions are marked and the first one focused. */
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
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.defaultPrevented) {
      e.preventDefault();
      review();
    }
  };
  const remaining = form.missing + form.errors + (noteProblem ? 1 : 0);
  // The questions still to answer or fix, named in the status line (WB-42).
  const open = f.questions
    .map((q, i) => ({ q, i, check: form.checks[i]! }))
    .filter(({ check }) => check.missing !== null || check.error !== null);
  // "Use Claude's recommendations" (WB-43): the questions with nothing chosen whose recommendation fits.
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
          <p>
            The form starts from the current answer (version {draft.expected.activeVersion}). Saving
            adds a new version; the earlier one stays in History.
          </p>
          <DialogButton disabled={locked} onClick={() => st().discard(projectId, detail.id)}>
            Cancel correction
          </DialogButton>
        </div>
      )}
      {changedSince && (
        <div className="decision__banner decision__banner--warning" role="alert">
          <p className="decision__banner-title">Changed while you were answering</p>
          <p>
            {detail.sha256 !== draft.expected.decisionSha256
              ? "Claude changed this decision after you started. Read it again; your input is kept."
              : "The answer files changed after you started. Your input is kept."}
          </p>
          <DialogButton
            onClick={() =>
              void reload().then(
                (d) => st().rebase(projectId, d),
                () => undefined,
              )
            }
          >
            Use the latest version
          </DialogButton>
        </div>
      )}
      {fillable.length > 0 && (
        <div className="decision-form__use-all">
          <DialogButton
            onClick={useRecommendations}
            title="Choose what Claude recommends where you have not chosen anything yet; you still review the answer before it is saved"
          >
            {fillable.length === 1
              ? "Use Claude's recommendation for the unanswered question"
              : `Use Claude's recommendations for the ${fillable.length} unanswered questions`}
          </DialogButton>
        </div>
      )}
      {f.questions.map((q, i) => (
        <QuestionCard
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
            Reason for the correction (optional)
          </span>
          <textarea
            className="decision-q__input decision-q__textarea"
            rows={2}
            value={draft.note}
            disabled={locked}
            placeholder="Why the answer changes — Claude Code reads it with the new version"
            aria-invalid={noteProblem ? true : undefined}
            onChange={(e) => {
              begin();
              st().update(projectId, detail.id, () => ({ note: e.target.value }));
            }}
          />
          {noteProblem && (
            <span className="decision-q__msg decision-q__msg--error">{noteProblem}</span>
          )}
        </label>
      )}
      {problems && (
        <div className="decision__banner decision__banner--danger" role="alert">
          <p className="decision__banner-title">
            Nothing was saved: the answer breaks the protocol's rules
          </p>
          <p>
            The problems are listed at the questions{problems.general.length > 0 ? " and here" : ""}
            .
          </p>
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
        <div className="decision__banner decision__banner--success" role="status">
          <p className="decision__banner-title">
            {correcting ? `Answer corrected — version ${saved.version}` : "Answered"}
          </p>
          <p>
            Saved as <code>{visible(saved.file)}</code>. Claude Code reads it from the decisions
            folder.
          </p>
        </div>
      ) : (
        <div className="decision-form__footer">
          {/* Operable while questions are missing (WB-42): a click marks them and focuses the first. */}
          <DialogButton
            kind="accent"
            className={`decision-form__review${remaining > 0 ? " decision-form__review--incomplete" : ""}`}
            disabled={locked}
            aria-disabled={remaining > 0 || undefined}
            aria-describedby={`${noteId}-status`}
            onClick={review}
          >
            {draft.phase === "saving"
              ? "Saving…"
              : correcting
                ? "Review correction…"
                : "Review answer…"}
          </DialogButton>
          <span className="decision-form__state">
            <span id={`${noteId}-status`} className="decision-form__status" role="status">
              {remaining > 0
                ? leftText(form.missing, form.errors + (noteProblem ? 1 : 0))
                : "Ready — review it before it is saved."}
            </span>
            {open.length > 0 && !locked && (
              <span className="decision-form__missing">
                {open.slice(0, MISSING_NAMED).map(({ q, i }) => (
                  <button
                    key={q.id}
                    type="button"
                    className="decision-form__missing-link"
                    title={`Go to question ${i + 1}`}
                    onClick={() => focusQuestion(i)}
                  >
                    {visible(q.header)}
                  </button>
                ))}
                {open.length > MISSING_NAMED && (
                  <span className="decision-form__missing-more">
                    +{open.length - MISSING_NAMED}
                  </span>
                )}
              </span>
            )}
          </span>
          <span
            className={`decision-form__keys${keysShown ? " decision-form__keys--shown" : ""}`}
            id={`${noteId}-keys`}
            aria-hidden="true"
          >
            {KEY_HINT}
          </span>
          <button
            type="button"
            className="decision-form__keys-toggle"
            aria-label="Keyboard keys"
            aria-expanded={keysShown}
            title={KEY_HINT}
            onClick={() => setKeysShown((x) => !x)}
          >
            ?
          </button>
        </div>
      )}
      {(draft.phase === "confirm" || draft.phase === "saving") && (
        <Confirmation
          detail={detail}
          draft={draft}
          saving={draft.phase === "saving"}
          onSave={() => {
            // Saved, the confirmation and the form's inputs go: the focus stays in the decision (its view), so Esc
            // still leads back to the list and a screen reader stays in place (F-M7-01).
            const view = root.current?.closest<HTMLElement>(".decision") ?? null;
            void st()
              .save(projectId, detail)
              .then((outcome) => {
                if (outcome?.kind !== "answered") return;
                // After the dialog has gone (it gives the focus back to what is no longer there): to "Next waiting
                // decision" when there is one (WB-25), else the view.
                setTimeout(() => {
                  if (!view?.isConnected) return;
                  const at = document.activeElement;
                  if (at && at !== document.body && view.contains(at)) return;
                  const next = view.querySelector<HTMLElement>(".decision__next-button");
                  (next ?? view).focus({ preventScroll: true });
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
          onReload={() =>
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

/** How many missing questions the status line names (the rest as "+N"). */
const MISSING_NAMED = 5;

const KEY_HINT = "↑↓ choose · 1–9 pick · Enter next · Tab question · Ctrl+Enter review · Esc back";

function leftText(missing: number, errors: number): string {
  const parts: string[] = [];
  if (missing > 0)
    parts.push(`${missing} required ${missing === 1 ? "question" : "questions"} to answer`);
  if (errors > 0) parts.push(`${errors} ${errors === 1 ? "answer" : "answers"} to fix`);
  return `${parts.join(", ")}.`;
}

/** The confirmation (AC-M7-10): every question's answer, that answers are kept, and for a correction its reason and
 * that Claude may already have acted on the earlier answer (D-163). Only "Save answer" saves. */
function Confirmation({
  detail,
  draft,
  saving,
  onSave,
  onBack,
}: {
  detail: DecisionDetail;
  draft: Draft;
  saving: boolean;
  onSave(): void;
  onBack(): void;
}) {
  const f = detail.decision!;
  const answers = toAnswers(f, draft.values);
  const correcting = draft.mode === "correct";
  return (
    <DialogCard
      modal
      tone={correcting ? "warning" : "info"}
      label={correcting ? "Save the corrected answer" : "Save your answer"}
      title={correcting ? "Save the corrected answer?" : "Save your answer?"}
      onEscape={() => !saving && onBack()}
      className="decision-confirm"
      actions={
        <>
          <DialogButton kind="success" autoFocus={!correcting} disabled={saving} onClick={onSave}>
            {saving ? "Saving…" : "Save answer"}
          </DialogButton>
          <DialogButton autoFocus={correcting} disabled={saving} onClick={onBack}>
            {correcting ? "Cancel" : "Back"}
          </DialogButton>
        </>
      }
    >
      <dl className="decision-confirm__list">
        {f.questions.map((q) => {
          const a = answers.find((x) => x.question_id === q.id);
          return (
            <div key={q.id} className="decision-confirm__row">
              <dt>{visible(q.header)}</dt>
              <dd>
                <span
                  className={
                    a?.option_ids || a?.other_text !== undefined || a?.text !== undefined
                      ? undefined
                      : "decision-confirm__none"
                  }
                >
                  {visible(answerWords(q, a))}
                </span>
                {a?.comment !== undefined && (
                  <span className="decision-confirm__comment">Comment: {visible(a.comment)}</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      {correcting && draft.note.trim() !== "" && (
        <div className="decision-confirm__reason">
          <span className="decision-q__comment-label">Reason: </span>
          <DecisionMarkdown text={draft.note} />
        </div>
      )}
      {correcting ? (
        <p>
          This becomes version {(draft.expected.activeVersion ?? 0) + 1}. Claude Code may already
          have acted on the earlier answer (version {draft.expected.activeVersion}); it stays in
          History, and Kodare does not tell Claude about the change.
        </p>
      ) : (
        <p>
          Answers are kept: once saved, a change is a correction, and this answer stays in History.
        </p>
      )}
    </DialogCard>
  );
}

const FAILURE_TITLE: Record<Exclude<DraftFailure["kind"], "invalid">, string> = {
  changed: "The decision changed outside Kodare",
  answeredMeanwhile: "This decision was answered meanwhile",
  correctedMeanwhile: "The answer was corrected meanwhile",
  gate: "Kodare may not write in this AI workspace now",
  notAnswerable: "This decision cannot be answered",
  notEligible: "The answer was not saved",
  io: "The answer could not be saved",
  error: "The answer could not be saved",
};

/** Why a save wrote nothing (D-142's warning card), with what to do: Reload when the decision changed. */
function FailureDialog({
  failure,
  onClose,
  onReload,
}: {
  failure: Exclude<DraftFailure, { kind: "invalid" }>;
  onClose(): void;
  onReload(): void;
}) {
  const reloadable =
    failure.kind === "changed" ||
    failure.kind === "answeredMeanwhile" ||
    failure.kind === "correctedMeanwhile";
  let advice: ReactNode;
  switch (failure.kind) {
    case "changed":
      advice =
        "Claude Code (or someone) changed the decision or its answer files after you opened the form. Nothing was saved and your input is kept: Reload shows the decision as it is now, then check your answer and save again.";
      break;
    case "answeredMeanwhile":
      advice =
        "Nothing was saved and your input is kept. Reload shows the answer it has now; your input then becomes a correction of it, which you can still save.";
      break;
    case "correctedMeanwhile":
      advice =
        "Another version became the active answer. Nothing was saved and your input is kept: Reload, then save it as a correction of the newest version.";
      break;
    case "gate":
      advice =
        "Nothing was saved; your input is kept. Check the AI workspace in Settings › Project, then try again.";
      break;
    case "notAnswerable":
      advice = "It may have been withdrawn, replaced or become invalid. Nothing was saved.";
      break;
    default:
      advice = "Nothing was saved; your input is kept. Try again in a moment.";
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
            <DialogButton kind="accent" autoFocus onClick={onReload}>
              Reload
            </DialogButton>
            <DialogButton onClick={onClose}>Close</DialogButton>
          </>
        ) : (
          <DialogButton kind="accent" autoFocus onClick={onClose}>
            OK
          </DialogButton>
        )
      }
    >
      <p>{advice}</p>
      <p className="decision-confirm__detail">{visible(failure.message)}</p>
    </DialogCard>
  );
}

/** The backend's problems of an invalid answer, per question (by the answer entry the path names) and the rest. */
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
