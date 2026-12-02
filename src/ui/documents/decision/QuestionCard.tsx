// One question of a decision (T-M7-03 read-only; T-M7-04 the answer form's inputs): its header chip, number, what it
// asks for and whether it is required, the prompt, the options with their descriptions — Claude's recommended
// option(s) marked "Recommended", never selected (REQ-DEC-15, -05, AC-M7-05) — and the focused option's preview beside
// them (below them when the view is narrow), Claude's recommendation with its rationale.
//
// Read-only (no `edit`): once answered, the active version's answer marked on the options, with its free text and
// comment. The options are one tab stop (a read-only radio group or group of checkboxes); the arrow keys, Home and End
// move between them and the preview follows the focus (as does the mouse).
//
// The answer form (`edit`, T-M7-04, D-164, AC-M7-09): the same card with working inputs — a radio group (single,
// yes/no) or checkboxes (multiple) with "Other…" as the last row when `allow_other`, its text field below the rows;
// a one-line input or a text area with a character counter (text); an optional comment, collapsed by default. Keys
// in the options: Up/Down (Left/Right) move, Home/End, 1–9 pick the n-th row, Enter or Space on a single-choice row
// selects it and goes on to the next question (`edit.onNext`), Space toggles a checkbox and Enter goes on. In the
// Other and comment fields Esc goes back to the options (an empty Other is unselected, an empty comment closed).
//
// T-INV-48: the recommendation box has "Use this" in the form (WB-43, DEC-000014 `use_rec`): the user's explicit click
// takes Claude's recommendation as the question's choice — never before the click (REQ-DEC-05) — and the answer still
// goes through Review and the confirmation. In a narrow card (below PREVIEW_BESIDE px) the preview shows directly
// under the current option instead of below the whole list (WB-45).
import {
  Fragment,
  useCallback,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { DecisionFile, DecisionQuestion, DecisionQuestionAnswer } from "../../../ipc/types";
import {
  charCount,
  pick,
  recommendedValue,
  setOther,
  toggle,
  usesRecommendation,
  type QuestionCheck,
  type QuestionValue,
} from "./answerRules";
import { DecisionMarkdown } from "./DecisionMarkdown";
import { selectableRow } from "../../selection";
import { useElementSize } from "../../useElementSize";
import { optionsOf, questionKind, recommendationFor, visible } from "./render";

export interface TextLinks {
  onExternalLink?(url: string): void;
  notify?(text: string): void;
}

/** The answer form's side of a question (T-M7-04). */
export interface QuestionEdit {
  value: QuestionValue;
  check: QuestionCheck;
  /** The user tried to go on: a missing required answer is shown as an error. */
  tried: boolean;
  /** Saving or saved: nothing can change. */
  locked: boolean;
  onChange(value: QuestionValue): void;
  /** Go on from this question (Enter / Space on a single choice, Enter on a checkbox or in a one-line field). */
  onNext(how: "enter" | "space"): void;
  /** Problems the backend reported for this question's answer. */
  problems?: string[];
}

export interface QuestionCardProps {
  decision: DecisionFile;
  question: DecisionQuestion;
  index: number;
  /** The active answer to this question (an answered decision), else null. Ignored with `edit`. */
  answer: DecisionQuestionAnswer | null;
  /** Whether the decision has an active answer (an unanswered optional question then says "Not answered"). */
  answered: boolean;
  links: TextLinks;
  edit?: QuestionEdit;
  /** The decision is withdrawn or superseded (F-M7-06): nothing can be answered, so no "write your own" hint. */
  closed?: boolean;
}

/** Below this card width (CSS px) the preview shows under the current option, not beside the options (WB-45). */
export const PREVIEW_BESIDE = 580;

type Option = ReturnType<typeof optionsOf>[number] & {
  description?: string;
  preview?: { kind: "markdown" | "code"; language?: string; content: string };
};

export function QuestionCard({
  decision,
  question: q,
  index,
  answer,
  answered,
  links,
  edit,
  closed = false,
}: QuestionCardProps) {
  const id = useId();
  const promptId = `${id}-prompt`;
  const msgId = `${id}-msg`;
  const options = optionsOf(q) as Option[];
  const rec = recommendationFor(decision, q.id);
  const recommended = new Set(rec?.option_ids ?? []);
  const allowOther = "allow_other" in q && q.allow_other;
  const multiple = q.type === "multiple";
  const chosen = new Set(edit ? edit.value.options : (answer?.option_ids ?? []));
  const otherChosen = edit ? edit.value.other : answer?.other_text !== undefined;
  const hasPreview = options.some((o) => o.preview);
  // Rows: the options, then "Other" when editing a question that allows it (a row of its own, reachable like them).
  const rowCount = options.length + (edit && allowOther ? 1 : 0);
  // The row whose preview shows / that has the tab stop: the chosen one, else the recommended one with a preview,
  // else the first.
  const [current, setCurrent] = useState(() => {
    const firstChosen = options.findIndex((o) => chosen.has(o.id));
    if (edit && firstChosen >= 0) return firstChosen;
    if (edit && otherChosen && allowOther) return options.length;
    const recPreview = options.findIndex((o) => o.preview && recommended.has(o.id));
    return Math.max(0, recPreview >= 0 ? recPreview : options.findIndex((o) => o.preview));
  });
  // The option the pointer rests on shows its preview, without moving the keyboard's place (WB-44, T-INV-46): the
  // arrows and the tab stop follow `current` (the focus) only; a focus or a key takes the preview back.
  const [pointed, setPointed] = useState<number | null>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const otherInput = useRef<HTMLInputElement>(null);
  const commentInput = useRef<HTMLTextAreaElement>(null);
  const commentButton = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLElement | null>(null);
  const [measure, size] = useElementSize<HTMLElement>();
  const cardRef = useCallback(
    (el: HTMLElement | null) => {
      card.current = el;
      measure(el);
    },
    [measure],
  );
  // Unmeasured (0) counts as wide.
  const narrow = size.width > 0 && size.width < PREVIEW_BESIDE;
  const move = (to: number) => {
    const n = rowCount;
    if (n === 0) return;
    const i = (to + n) % n;
    setCurrent(i);
    setPointed(null);
    rows.current[i]?.focus();
  };
  const locked = edit?.locked ?? false;
  const change = (v: QuestionValue) => {
    if (edit && !locked) edit.onChange(v);
  };
  /** Row `i` chosen (a click, a key). Answers whether a single choice was made (then Enter / Space go on). */
  const activate = (i: number, focusOther: boolean): boolean => {
    if (!edit || locked) return false;
    const v = edit.value;
    setCurrent(i);
    if (i === options.length) {
      // "Other": selected (for a checkbox toggled), its field focused to write in.
      const on = multiple ? !v.other : true;
      change(setOther(v, on, multiple));
      if (on && focusOther) setTimeout(() => otherInput.current?.focus(), 0);
      return false;
    }
    const o = options[i];
    if (!o) return false;
    if (multiple) {
      change(toggle(v, o.id, q.type === "multiple" ? q.max_select : 1));
      return false;
    }
    change(pick(v, o.id));
    return true;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(current + 1),
      ArrowRight: () => move(current + 1),
      ArrowUp: () => move(current - 1),
      ArrowLeft: () => move(current - 1),
      Home: () => move(0),
      End: () => move(rowCount - 1),
    };
    if (edit && !locked) {
      if (/^[1-9]$/.test(e.key)) {
        const i = Number(e.key) - 1;
        if (i < rowCount) {
          e.preventDefault();
          rows.current[i]?.focus();
          if (activate(i, true)) edit.onNext("space");
        }
        return;
      }
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        const isOther = current === options.length;
        if (multiple) {
          if (e.key === " ") activate(current, true);
          else edit.onNext("enter");
          return;
        }
        if (isOther) {
          activate(current, true);
          return;
        }
        // On a single choice: selects it and goes on (Enter on the chosen one goes on too).
        activate(current, false);
        edit.onNext(e.key === "Enter" ? "enter" : "space");
        return;
      }
    }
    const act = keys[e.key];
    if (!act) return;
    e.preventDefault();
    act();
  };
  // The row whose preview shows: the one pointed at (with a preview), else the keyboard's.
  const previewed = pointed !== null && options[pointed]?.preview ? pointed : current;
  const shown = options[previewed]?.preview ? options[previewed] : undefined;
  const recLabels = (rec?.option_ids ?? []).map(
    (oid) => options.find((o) => o.id === oid)?.label ?? oid,
  );
  const v = edit?.value;
  const check = edit?.check;
  const message = check?.error ?? (edit?.tried ? check?.missing : null) ?? null;
  const hint = !message && edit && !check?.answered ? (check?.missing ?? null) : null;
  const problems = edit?.problems ?? [];

  // The focused option's preview: beside the options, or (narrow) right under the current option.
  const previewBlock = hasPreview && previewed < options.length && (
    <div
      className={`decision-q__preview${narrow ? " decision-q__preview--inline" : ""}`}
      aria-live="polite"
    >
      {shown?.preview ? (
        <>
          <p className="decision-q__preview-title">Preview · {visible(shown.label)}</p>
          <DecisionMarkdown
            key={shown.id}
            label={`Preview of ${visible(shown.label)}`}
            {...(shown.preview.kind === "code"
              ? {
                  code: {
                    content: shown.preview.content,
                    language: shown.preview.language,
                  },
                }
              : { text: shown.preview.content })}
            {...links}
          />
        </>
      ) : (
        <p className="decision-q__placeholder">
          {`${visible(options[previewed]?.label ?? "")} has no preview.`}
        </p>
      )}
    </div>
  );

  // "Use this" in the recommendation box (WB-43): only in the form, and only while the choice is not already it.
  const recValue = edit && rec ? recommendedValue(q, rec, edit.value) : null;
  const canUseRec =
    !!edit && !locked && recValue !== null && !usesRecommendation(q, rec, edit.value);
  const useRecommendation = () => {
    if (!edit || !recValue || locked) return;
    edit.onChange(recValue);
    // The focus goes to what was chosen: the (first) recommended option, or the text field.
    const first = options.findIndex((o) => recValue.options.includes(o.id));
    if (first >= 0) setCurrent(first);
    setTimeout(() => {
      const target =
        first >= 0
          ? rows.current[first]
          : card.current?.querySelector<HTMLElement>(
              ".decision-q__textbox input, .decision-q__textbox textarea",
            );
      target?.focus();
    }, 0);
  };

  const optionRows = (
    <div
      className="decision-q__options"
      role={multiple ? "group" : "radiogroup"}
      aria-labelledby={promptId}
      aria-readonly={edit ? undefined : multiple ? undefined : true}
      aria-required={edit && q.required && !multiple ? true : undefined}
      aria-invalid={edit && message ? true : undefined}
      aria-describedby={edit && (message || hint) ? msgId : undefined}
      aria-disabled={locked || undefined}
      onKeyDown={onKeyDown}
    >
      {options.map((o, i) => {
        const isRec = recommended.has(o.id);
        const isChosen = chosen.has(o.id);
        const full =
          edit &&
          multiple &&
          !isChosen &&
          q.type === "multiple" &&
          v!.options.length >= q.max_select;
        return (
          <Fragment key={o.id}>
            <div
              ref={(el) => {
                rows.current[i] = el;
              }}
              role={multiple ? "checkbox" : "radio"}
              aria-checked={isChosen}
              aria-readonly={!edit && multiple ? true : undefined}
              aria-disabled={full || locked ? true : undefined}
              aria-label={`${visible(o.label)}${isRec ? ", recommended by Claude" : ""}${!edit && isChosen ? ", chosen" : ""}`}
              aria-keyshortcuts={edit && i < 9 ? String(i + 1) : undefined}
              tabIndex={i === current ? 0 : -1}
              className={`decision-opt${edit ? " decision-opt--input" : ""}${isRec ? " decision-opt--recommended" : ""}${isChosen ? " decision-opt--chosen" : ""}${i === previewed && hasPreview ? " decision-opt--current" : ""}${full ? " decision-opt--full" : ""}`}
              onFocus={() => {
                setCurrent(i);
                setPointed(null);
              }}
              onMouseEnter={() => o.preview && setPointed(i)}
              {...selectableRow(() => (edit ? activate(i, true) : setCurrent(i)))}
            >
              <span
                className={`decision-opt__mark decision-opt__mark--${multiple ? "box" : "round"}`}
                aria-hidden="true"
              >
                {isChosen ? (multiple ? "✓" : "●") : ""}
              </span>
              <span className="decision-opt__main">
                <span className="decision-opt__label">
                  {visible(o.label)}
                  {isRec && <span className="decision-badge decision-badge--rec">Recommended</span>}
                  {!edit && isChosen && (
                    <span className="decision-badge decision-badge--chosen">Chosen</span>
                  )}
                </span>
                {o.description && (
                  <DecisionMarkdown
                    text={o.description}
                    className="decision-opt__desc"
                    {...links}
                  />
                )}
              </span>
              {edit && i < 9 && (
                <kbd className="decision-opt__key" aria-hidden="true">
                  {i + 1}
                </kbd>
              )}
            </div>
            {narrow && i === previewed && previewBlock}
          </Fragment>
        );
      })}
      {allowOther && edit && (
        <div
          ref={(el) => {
            rows.current[options.length] = el;
          }}
          role={multiple ? "checkbox" : "radio"}
          aria-checked={otherChosen}
          aria-label="Other: write your own answer"
          aria-disabled={locked || undefined}
          aria-keyshortcuts={options.length < 9 ? String(options.length + 1) : undefined}
          tabIndex={current === options.length ? 0 : -1}
          className={`decision-opt decision-opt--input decision-opt--other${otherChosen ? " decision-opt--chosen" : ""}`}
          onFocus={() => {
            setCurrent(options.length);
            setPointed(null);
          }}
          onClick={() => activate(options.length, true)}
        >
          <span
            className={`decision-opt__mark decision-opt__mark--${multiple ? "box" : "round"}`}
            aria-hidden="true"
          >
            {otherChosen ? (multiple ? "✓" : "●") : ""}
          </span>
          <span className="decision-opt__main">
            <span className="decision-opt__label">Other…</span>
            {!otherChosen && (
              <span className="decision-opt__hint">Write your own answer instead.</span>
            )}
          </span>
          {options.length < 9 && (
            <kbd className="decision-opt__key" aria-hidden="true">
              {options.length + 1}
            </kbd>
          )}
        </div>
      )}
      {allowOther && !edit && (
        <div
          className={`decision-opt decision-opt--other${answer?.other_text !== undefined ? " decision-opt--chosen" : ""}`}
        >
          <span
            className={`decision-opt__mark decision-opt__mark--${multiple ? "box" : "round"}`}
            aria-hidden="true"
          >
            {answer?.other_text !== undefined ? (multiple ? "✓" : "●") : ""}
          </span>
          <span className="decision-opt__main">
            <span className="decision-opt__label">
              Other
              {answer?.other_text !== undefined && (
                <span className="decision-badge decision-badge--chosen">Chosen</span>
              )}
            </span>
            {answer?.other_text !== undefined ? (
              <span className="decision-opt__other-text">{visible(answer.other_text)}</span>
            ) : closed ? null : (
              <span className="decision-opt__hint">You can write your own answer.</span>
            )}
          </span>
        </div>
      )}
    </div>
  );

  /** Esc in the Other / comment field: back to the options (or the comment button), handled here only. */
  const escapeTo = (
    e: KeyboardEvent<HTMLElement>,
    target: () => HTMLElement | null | undefined,
    after?: () => void,
  ) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    after?.();
    setTimeout(() => target()?.focus(), 0);
  };

  return (
    <section
      ref={cardRef}
      className={`decision-q${edit ? " decision-q--edit" : ""}${edit && message ? " decision-q--invalid" : ""}${narrow ? " decision-q--narrow" : ""}`}
      aria-labelledby={promptId}
      data-question={q.id}
      data-unanswered={(edit ? !check?.answered : answer === null) ? "" : undefined}
    >
      <div className="decision-q__head">
        <span className="decision-q__chip">{visible(q.header)}</span>
        <span className="decision-q__number">
          Question {index + 1} of {decision.questions.length}
        </span>
        <span className="decision-q__kind">{questionKind(q)}</span>
        <span className={q.required ? "decision-q__req" : "decision-q__opt"}>
          {q.required ? "Required" : "Optional"}
        </span>
        {edit && check?.answered && (
          <span className="decision-q__done" aria-label="Answered">
            ✓ Answered
          </span>
        )}
      </div>
      <h4 id={promptId} className="decision-q__prompt">
        {visible(q.prompt)}
      </h4>
      {q.type === "text" ? (
        edit ? (
          <TextInput
            q={q}
            value={v!.text}
            locked={locked}
            labelledBy={promptId}
            describedBy={message || hint ? msgId : undefined}
            invalid={!!message}
            onChange={(text) => change({ ...v!, text })}
            onEnter={() => edit.onNext("enter")}
          />
        ) : (
          <div className="decision-q__text">
            {answer?.text !== undefined ? (
              <p className="decision-q__answer-text" aria-label="Answer">
                {visible(answer.text)}
              </p>
            ) : (
              <p className="decision-q__placeholder">
                {answered
                  ? "Not answered."
                  : q.placeholder
                    ? `Example: ${visible(q.placeholder)}`
                    : "Not answered yet."}
              </p>
            )}
          </div>
        )
      ) : (
        <div className={`decision-q__body${hasPreview ? " decision-q__body--preview" : ""}`}>
          <div className="decision-q__choices">
            {optionRows}
            {edit && allowOther && otherChosen && (
              <label className="decision-q__other">
                <span className="decision-q__field-label">Your own answer</span>
                <input
                  ref={otherInput}
                  type="text"
                  className="decision-q__input"
                  value={v!.otherText}
                  disabled={locked}
                  placeholder="Write your answer"
                  aria-invalid={check?.error && v!.other ? true : undefined}
                  onChange={(e) => change({ ...v!, otherText: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.ctrlKey && !e.shiftKey) {
                      e.preventDefault();
                      edit.onNext("enter");
                    }
                    escapeTo(
                      e,
                      () => rows.current[options.length],
                      () => {
                        if (v!.otherText.trim() === "") change(setOther(v!, false, multiple));
                      },
                    );
                  }}
                />
              </label>
            )}
          </div>
          {!narrow && previewBlock}
        </div>
      )}
      {edit && (message || hint) && (
        <p
          id={msgId}
          className={`decision-q__msg${message ? " decision-q__msg--error" : ""}`}
          role={message ? "alert" : undefined}
        >
          {message ?? hint}
        </p>
      )}
      {problems.length > 0 && (
        <ul className="decision-q__problems" role="alert">
          {problems.map((p, i) => (
            <li key={i}>{visible(p)}</li>
          ))}
        </ul>
      )}
      {!edit && answered && !answer && q.type !== "text" && (
        <p className="decision-q__placeholder">Not answered.</p>
      )}
      {!edit && answer?.comment !== undefined && (
        <p className="decision-q__comment">
          <span className="decision-q__comment-label">Comment: </span>
          {visible(answer.comment)}
        </p>
      )}
      {edit &&
        (v!.commentOpen ? (
          <label className="decision-q__comment-field">
            <span className="decision-q__field-label">Comment (optional)</span>
            <textarea
              ref={commentInput}
              className="decision-q__input decision-q__textarea"
              rows={2}
              value={v!.comment}
              disabled={locked}
              placeholder="Anything Claude should know about your answer"
              onChange={(e) => change({ ...v!, comment: e.target.value })}
              onKeyDown={(e) =>
                escapeTo(
                  e,
                  () =>
                    (v!.comment.trim() === "" ? commentButton.current : rows.current[current]) ??
                    commentInput.current,
                  () => {
                    if (v!.comment.trim() === "")
                      change({ ...v!, comment: "", commentOpen: false });
                  },
                )
              }
            />
          </label>
        ) : (
          <button
            ref={commentButton}
            type="button"
            className="decision-q__add-comment"
            disabled={locked}
            onClick={() => {
              change({ ...v!, commentOpen: true });
              setTimeout(() => commentInput.current?.focus(), 0);
            }}
          >
            + Add a comment
          </button>
        ))}
      {rec && (
        <div className="decision-rec" role="note" aria-label="Claude's recommendation">
          <p className="decision-rec__title">
            <span className="decision-rec__star" aria-hidden="true">
              ★
            </span>{" "}
            Claude recommends{" "}
            <strong>
              {rec.text !== undefined
                ? `“${visible(rec.text)}”`
                : recLabels.map(visible).join(", ")}
            </strong>
          </p>
          <DecisionMarkdown text={rec.rationale} className="decision-rec__why" {...links} />
          {canUseRec && (
            <button
              type="button"
              className="decision-rec__use"
              aria-label={`Use Claude's recommendation for ${visible(q.header)}`}
              title="Choose what Claude recommends; you still review the answer before it is saved"
              onClick={useRecommendation}
            >
              Use this
            </button>
          )}
          {edit && recValue !== null && !canUseRec && !locked && (
            <p className="decision-rec__used">✓ Your choice is the recommendation.</p>
          )}
        </div>
      )}
    </section>
  );
}

/** A text question's field: one line or several, the placeholder, and the character counter against `max_length`. */
function TextInput({
  q,
  value,
  locked,
  labelledBy,
  describedBy,
  invalid,
  onChange,
  onEnter,
}: {
  q: Extract<DecisionQuestion, { type: "text" }>;
  value: string;
  locked: boolean;
  labelledBy: string;
  describedBy?: string;
  invalid: boolean;
  onChange(text: string): void;
  onEnter(): void;
}): ReactNode {
  const counterId = useId();
  const n = charCount(value);
  const showCounter = q.max_length < 16384 || n > 1000;
  const common = {
    className: `decision-q__input${q.multiline ? " decision-q__textarea" : ""}`,
    value,
    disabled: locked,
    placeholder: q.placeholder ? visible(q.placeholder) : undefined,
    "aria-labelledby": labelledBy,
    "aria-describedby":
      [describedBy, showCounter ? counterId : null].filter(Boolean).join(" ") || undefined,
    "aria-required": q.required || undefined,
    "aria-invalid": invalid || undefined,
  };
  return (
    <div className="decision-q__textbox">
      {q.multiline ? (
        <textarea {...common} rows={5} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input
          {...common}
          type="text"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.ctrlKey && !e.shiftKey && !e.altKey) {
              e.preventDefault();
              onEnter();
            }
          }}
        />
      )}
      {showCounter && (
        <span
          id={counterId}
          className={`decision-q__counter${n > q.max_length ? " decision-q__counter--over" : ""}`}
        >
          {n} / {q.max_length}
        </span>
      )}
    </div>
  );
}
