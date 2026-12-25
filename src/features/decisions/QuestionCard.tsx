// Claude's recommendation is told in its option, never selected before the user's click. The options
// are one tab stop: the arrows, Home and End move, and the preview follows the focus and the mouse
// (in a narrow card a finished click or a key).
// In the form 1–9 pick a row, Enter goes on, and Esc in the Other and comment fields goes back to
// the options. Answered, a question is its chosen options; the others are folded.
import {
  Fragment,
  useCallback,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Button } from "../../ui/common/Button";
import type { DecisionFile, DecisionQuestion, DecisionQuestionAnswer } from "../../ipc/types";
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
import { LinkedText, type ItemLinks } from "../../ui/common/ItemLink";
import { DecisionMarkdown } from "../../ui/documents/markdown/DecisionMarkdown";
import { selectableRow } from "../../ui/selection";
import { shortName, useAgent } from "../../state/agents";
import { useElementSize } from "../../ui/useElementSize";
import { optionsOf, questionHint, recommendationFor, visible } from "./render";
import { ErrorLine } from "../../ui/common/loadStates";

export interface TextLinks {
  onExternalLink?(url: string): void;
  notify?(text: string): void;
  items?: ItemLinks;
}

/** A click or a key on a link in an option's text opens the link; it does not choose the option. */
const onLink = (e: { nativeEvent: Event }): boolean =>
  e.nativeEvent.composedPath().some((n) => n instanceof HTMLAnchorElement);

/** Text that starts a list, a heading or another block keeps its own first line. */
const STARTS_BLOCK = /^(?: {4}|\s*(?:[-*+] |#|>|\||```|~~~|\d+[.)] ))/;
const recommends = (agent: string, rationale: string): string =>
  `**★ ${agent} recommends:**${STARTS_BLOCK.test(rationale) ? "\n\n" : " "}${rationale}`;

/** Set in the answer form; without it the card is read-only. */
interface QuestionEdit {
  value: QuestionValue;
  check: QuestionCheck;
  /** The user tried to go on: a missing required answer is shown as an error. */
  tried: boolean;
  /** Saving or saved: nothing can change. */
  locked: boolean;
  onChange(value: QuestionValue): void;
  /** Enter / Space on a single choice, Enter on a checkbox or in a one-line field. */
  onNext(how: "enter" | "space"): void;
  /** Reported by the backend for this question's answer. */
  problems?: string[];
}

interface QuestionCardProps {
  projectId: string;
  decision: DecisionFile;
  question: DecisionQuestion;
  index: number;
  /** The active answer to this question, else null. Ignored with `edit`. */
  answer: DecisionQuestionAnswer | null;
  /**
   * Whether the decision has an active answer: only what was chosen is then shown at first, or "Not
   * answered".
   */
  answered: boolean;
  links: TextLinks;
  edit?: QuestionEdit;
}

/**
 * CSS px; in a narrower card the preview shows under the current option, not beside the options.
 */
const PREVIEW_BESIDE = 580;

type Option = ReturnType<typeof optionsOf>[number] & {
  description?: string;
  preview?: { kind: "markdown" | "code"; language?: string; content: string };
};

export function QuestionCard({
  projectId,
  decision,
  question: q,
  index,
  answer,
  answered,
  links,
  edit,
}: QuestionCardProps) {
  const agent = shortName(useAgent(projectId));
  const id = useId();
  const promptId = `${id}-prompt`;
  const msgId = `${id}-msg`;
  const hintId = `${id}-hint`;
  const hint =
    edit || !answered
      ? [questionHint(q), q.required ? null : "Optional"].filter(Boolean).join(" · ")
      : "";
  const options = optionsOf(q) as Option[];
  const rec = recommendationFor(decision, q.id);
  const recommended = new Set(rec?.option_ids ?? []);
  const allowOther = "allow_other" in q && q.allow_other;
  const multiple = q.type === "multiple";
  const chosen = new Set(edit ? edit.value.options : (answer?.option_ids ?? []));
  const otherChosen = edit ? edit.value.other : answer?.other_text !== undefined;
  // An empty form would look as if something was left to choose.
  const [unfolded, setUnfolded] = useState(false);
  const folded = !edit && answered && !unfolded;
  const recAt = options.findIndex((o) => recommended.has(o.id));
  const hasPreview = options.some((o) => o.preview);
  // "Other" is a row of its own, reachable like the options.
  const rowCount = options.length + (edit && allowOther ? 1 : 0);
  // The row that has the tab stop: the chosen one, else the recommended one with a preview, else
  // the first.
  const [current, setCurrent] = useState(() => {
    const firstChosen = options.findIndex((o) => chosen.has(o.id));
    if (edit && firstChosen >= 0) return firstChosen;
    if (edit && otherChosen && allowOther) return options.length;
    const recPreview = options.findIndex((o) => o.preview && recommended.has(o.id));
    return Math.max(0, recPreview >= 0 ? recPreview : options.findIndex((o) => o.preview));
  });
  // The option the pointer rests on shows its preview without moving the keyboard's place; a focus
  // or a key takes the preview back.
  const [pointed, setPointed] = useState<number | null>(null);
  // What a narrow card previews. There the preview is between the options: one that closed at the
  // pointer or at the press's focus would move the option away before the button is released.
  const [opened, setOpened] = useState(current);
  const goTo = (i: number) => {
    setCurrent(i);
    setOpened(i);
  };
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
    goTo(i);
    setPointed(null);
    rows.current[i]?.focus();
  };
  const locked = edit?.locked ?? false;
  const change = (v: QuestionValue) => {
    if (edit && !locked) edit.onChange(v);
  };
  /** Returns whether a single choice was made (then Enter / Space go on). */
  const activate = (i: number, focusOther: boolean): boolean => {
    if (!edit || locked) return false;
    const v = edit.value;
    goTo(i);
    if (i === options.length) {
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
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(current + 1),
      ArrowRight: () => move(current + 1),
      ArrowUp: () => move(current - 1),
      ArrowLeft: () => move(current - 1),
      Home: () => move(0),
      End: () => move(rowCount - 1),
    };
    if ((e.key === "Enter" || e.key === " ") && onLink(e)) return;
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
        // Enter on the chosen one goes on too.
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
  const hovered = pointed !== null && options[pointed]?.preview ? pointed : current;
  const previewed = narrow ? opened : hovered;
  const shown = options[previewed]?.preview ? options[previewed] : undefined;
  const v = edit?.value;
  const check = edit?.check;
  const message = check?.error ?? (edit?.tried ? check?.missing : null) ?? null;
  const problems = edit?.problems ?? [];

  const previewBlock = hasPreview && previewed < options.length && (
    <div className={`decision-q__preview${narrow ? " decision-q__preview--inline" : ""}`}>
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
        <p className="decision-q__placeholder">No preview</p>
      )}
    </div>
  );

  // Only where one click on an option does not do the same, and while the choice is not already it.
  const recValue =
    edit && rec && (q.type === "text" || recommended.size > 1)
      ? recommendedValue(q, rec, edit.value)
      : null;
  const canUseRec =
    !!edit && !locked && recValue !== null && !usesRecommendation(q, rec, edit.value);
  const useRecommendation = () => {
    if (!edit || !recValue || locked) return;
    edit.onChange(recValue);
    // The focus goes to what was chosen: the (first) recommended option, or the text field.
    const first = options.findIndex((o) => recValue.options.includes(o.id));
    if (first >= 0) goTo(first);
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

  // Not role="group": Orca does not name one, as WebKitGTK hands it over.
  const Options = multiple ? "fieldset" : "div";
  const optionRows = (
    <Options
      className={`decision-q__options${edit ? " decision-q__options--input" : ""}`}
      role={multiple ? undefined : "radiogroup"}
      aria-labelledby={promptId}
      aria-readonly={edit ? undefined : multiple ? undefined : true}
      aria-required={edit && q.required && !multiple ? true : undefined}
      aria-invalid={edit && message ? true : undefined}
      aria-describedby={
        [hint && hintId, edit && message && msgId].filter(Boolean).join(" ") || undefined
      }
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
        // An option's own content is not read out, and its Markdown is in a shadow root.
        const about = [
          o.description,
          i === recAt && rec ? `${agent} recommends: ${rec.rationale}` : "",
          o.preview ? "Has a preview." : "",
        ]
          .filter(Boolean)
          .join("\n");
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
              aria-label={`${visible(o.label)}${isRec ? `, recommended by ${agent}` : ""}${!edit && isChosen ? ", chosen" : ""}`}
              aria-describedby={about ? `${id}-about-${i}` : undefined}
              aria-keyshortcuts={edit && i < 9 ? String(i + 1) : undefined}
              tabIndex={i === current ? 0 : -1}
              className={`decision-opt${edit ? " decision-opt--input" : ""}${isChosen ? " decision-opt--chosen" : ""}${full ? " decision-opt--full" : ""}`}
              onFocus={() => {
                setCurrent(i);
                setPointed(null);
              }}
              onMouseEnter={() => o.preview && setPointed(i)}
              {...selectableRow((e) => {
                if (onLink(e)) return;
                if (edit) activate(i, true);
                else goTo(i);
              })}
            >
              <span
                className={`decision-opt__mark decision-opt__mark--${multiple ? "box" : "round"}`}
                aria-hidden="true"
              >
                {isChosen ? (multiple ? "✓" : "●") : ""}
              </span>
              <span className="decision-opt__main">
                <span className="decision-opt__label">{visible(o.label)}</span>
                {o.description && (
                  <DecisionMarkdown
                    text={o.description}
                    className="decision-opt__desc"
                    {...links}
                  />
                )}
                {isRec &&
                  (i === recAt && rec ? (
                    <DecisionMarkdown
                      text={recommends(agent, rec.rationale)}
                      className="decision-opt__rec"
                      {...links}
                    />
                  ) : (
                    <span className="decision-opt__rec">★ {agent} recommends</span>
                  ))}
              </span>
              {edit && i < 9 && (
                <kbd className="decision-opt__key" aria-hidden="true">
                  {i + 1}
                </kbd>
              )}
            </div>
            {narrow && i === previewed && previewBlock}
            {about && (
              <span id={`${id}-about-${i}`} hidden>
                {visible(about)}
              </span>
            )}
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
            <span className="decision-opt__label">Other</span>
            {answer?.other_text !== undefined && (
              <span className="decision-opt__other-text">{visible(answer.other_text)}</span>
            )}
          </span>
        </div>
      )}
    </Options>
  );

  /** Esc in the Other / comment field, handled here only. */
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
      {decision.questions.length > 1 && (
        <p className="decision-q__head">
          {index + 1} of {decision.questions.length} · {visible(q.header)}
        </p>
      )}
      <h3 id={promptId} className="decision-q__prompt">
        {visible(q.prompt)}
      </h3>
      {hint && (
        <p id={hintId} className="decision-q__hint">
          {hint}
        </p>
      )}
      {q.type === "text" ? (
        edit ? (
          <TextInput
            q={q}
            value={v!.text}
            locked={locked}
            labelledBy={promptId}
            describedBy={[hint && hintId, message && msgId].filter(Boolean).join(" ") || undefined}
            invalid={!!message}
            onChange={(text) => change({ ...v!, text })}
            onEnter={() => edit.onNext("enter")}
          />
        ) : (
          <div className="decision-q__text">
            {answer?.text !== undefined ? (
              <p className="decision-q__answer-text" aria-label="Answer">
                <LinkedText text={answer.text} items={links.items} />
              </p>
            ) : (
              <p className="decision-q__placeholder">
                {!answered && q.placeholder ? `Example: ${visible(q.placeholder)}` : "Not answered"}
              </p>
            )}
          </div>
        )
      ) : folded ? (
        <Chosen
          labels={[...chosen].map((c) => options.find((o) => o.id === c)?.label ?? c)}
          other={answer?.other_text}
          links={links}
        />
      ) : (
        <div className="decision-q__body">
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
      {rec && recAt < 0 && !folded && (
        <div className="decision-q__rec" role="note" aria-label={`${agent}'s recommendation`}>
          {rec.text !== undefined && <p className="decision-q__rec-text">“{visible(rec.text)}”</p>}
          <DecisionMarkdown text={recommends(agent, rec.rationale)} {...links} />
        </div>
      )}
      {canUseRec && (
        <Button
          kind="quiet"
          className="decision-q__use"
          aria-describedby={promptId}
          onClick={useRecommendation}
        >
          {q.type === "text" ? "Use this text" : "Use the recommended options"}
        </Button>
      )}
      {edit && message && (
        <ErrorLine id={msgId} className="decision-q__msg">
          {message}
        </ErrorLine>
      )}
      {problems.length > 0 && (
        <ul className="decision-q__problems" role="alert">
          {problems.map((p, i) => (
            <li key={i}>{visible(p)}</li>
          ))}
        </ul>
      )}
      {!edit && answered && q.type !== "text" && (
        <Button
          kind="quiet"
          className="decision-q__others"
          aria-expanded={unfolded}
          onClick={() => setUnfolded(!unfolded)}
        >
          {unfolded ? "Hide" : "Show"} the {chosen.size > 0 || otherChosen ? "other " : ""}options
        </Button>
      )}
      {!edit && answer?.comment !== undefined && (
        <p className="decision-q__comment">
          <span className="decision-q__comment-label">Comment: </span>
          <LinkedText text={answer.comment} items={links.items} />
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
          <Button
            kind="quiet"
            ref={commentButton}
            className="decision-q__add-comment"
            disabled={locked}
            onClick={() => {
              change({ ...v!, commentOpen: true });
              setTimeout(() => commentInput.current?.focus(), 0);
            }}
          >
            + Add a comment
          </Button>
        ))}
    </section>
  );
}

function Chosen({
  labels,
  other,
  links,
}: {
  labels: string[];
  other: string | undefined;
  links: TextLinks;
}) {
  if (labels.length === 0 && other === undefined)
    return <p className="decision-q__placeholder">Not answered</p>;
  return (
    <ul className="decision-q__chosen" aria-label="Answer">
      {labels.map((l, i) => (
        <li key={i}>{visible(l)}</li>
      ))}
      {other !== undefined && (
        <li>
          Other: <LinkedText text={other} items={links.items} />
        </li>
      )}
    </ul>
  );
}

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
