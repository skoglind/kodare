// The answer form's model and rules (T-M7-04): what the user filled in per question, how it becomes the answer file's
// `answers` (decision protocol §5.2), and whether each question is answered — the backend's rules (§5.3, the validator
// in `kodare_core::decisions::validate`) mirrored for the form's messages and its disabled "Review answer". The
// backend checks everything again; nothing here is trusted by it.
import type { DecisionFile, DecisionQuestion, DecisionQuestionAnswer } from "../../../ipc/types";
import { optionsOf } from "./render";

/** What the user filled in for one question. `other`: the "Other" choice is selected (its text in `otherText`). */
export interface QuestionValue {
  options: string[];
  other: boolean;
  otherText: string;
  text: string;
  comment: string;
  /** The comment field is shown (collapsed by default). */
  commentOpen: boolean;
}

export type FormValues = Record<string, QuestionValue>;

export const EMPTY_VALUE: QuestionValue = {
  options: [],
  other: false,
  otherText: "",
  text: "",
  comment: "",
  commentOpen: false,
};

/** The protocol's limit of `other_text`, `comment` and a correction's `note` (UTF-8 bytes, §3). */
export const MAX_TEXT_BYTES = 16 * 1024;

const bytes = (s: string): number => new TextEncoder().encode(s).length;
/** Characters as the backend counts them (Unicode scalar values). */
export const charCount = (s: string): number => [...s].length;
const blank = (s: string): boolean => s.trim() === "";
// DEL and the C1 controls as well, as the backend (SEC-17).
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

/**
 * A record keyed by ids from a decision file (question ids): no prototype, so an id such as `constructor` or
 * `toString` — valid in the protocol (`[a-z][a-z0-9_]*`) — is an ordinary key. Kodare freezes `Object.prototype`
 * (Tauri's `freezePrototype`), so assigning such a key on a plain `{}` throws "Attempted to assign to readonly
 * property", and reading it returns the prototype's function (the render error of a decision with a question named
 * `constructor`, 2026-11-30).
 */
export function idRecord<T>(entries?: Readonly<Record<string, T>>): Record<string, T> {
  const out = Object.create(null) as Record<string, T>;
  if (entries) for (const k of Object.keys(entries)) out[k] = entries[k]!;
  return out;
}

/** `record[key]` when it is the record's own entry (never something from `Object.prototype`). */
export function own<T>(
  record: Readonly<Record<string, T>> | null | undefined,
  key: string,
): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The values for a fresh form: empty, or `answers` (a correction's active answer, a paused proposal) filled in. */
export function valuesFrom(
  decision: DecisionFile,
  answers: DecisionQuestionAnswer[] | null | undefined,
): FormValues {
  const out: FormValues = idRecord();
  for (const q of decision.questions) {
    const a = answers?.find((x) => x.question_id === q.id);
    const known = new Set(optionsOf(q).map((o) => o.id));
    out[q.id] = {
      options: (a?.option_ids ?? []).filter((id) => known.has(id)),
      other: a?.other_text !== undefined,
      otherText: a?.other_text ?? "",
      text: a?.text ?? "",
      comment: a?.comment ?? "",
      commentOpen: a?.comment !== undefined,
    };
  }
  return out;
}

export const valueOf = (values: FormValues, q: DecisionQuestion): QuestionValue =>
  own(values, q.id) ?? EMPTY_VALUE;

/** Selecting option `id` of a single-choice or yes/no question: it alone, "Other" off. */
export function pick(v: QuestionValue, id: string): QuestionValue {
  return { ...v, options: [id], other: false };
}

/** Toggling option `id` of a multiple-choice question (not beyond `max_select`: a full set takes no more). */
export function toggle(v: QuestionValue, id: string, max: number): QuestionValue {
  if (v.options.includes(id)) return { ...v, options: v.options.filter((x) => x !== id) };
  if (v.options.length >= max) return v;
  return { ...v, options: [...v.options, id] };
}

/** "Other" on: for a single choice it replaces the option; for multiple it is added to them. */
export function setOther(v: QuestionValue, on: boolean, multiple: boolean): QuestionValue {
  if (!on) return { ...v, other: false };
  return multiple ? { ...v, other: true } : { ...v, options: [], other: true };
}

/** Claude's recommendation for a question (decision protocol §4.5). */
export type Recommendation = DecisionFile["recommendation"][number];

/**
 * The question's value with Claude's recommendation taken as the user's own choice (WB-43, DEC-000014 `use_rec`):
 * the recommended option(s) (a single choice: it alone, "Other" off; multiple: exactly those) or the recommended text;
 * the comment is kept. Only ever called on the user's click — a recommendation is never pre-selected (REQ-DEC-05) —
 * and the answer still goes through Review and the confirmation. Null when the recommendation does not fit the
 * question (an unknown option, no text for a text question): nothing to take.
 */
export function recommendedValue(
  q: DecisionQuestion,
  rec: Recommendation | null,
  v: QuestionValue,
): QuestionValue | null {
  if (!rec) return null;
  if (q.type === "text") {
    if (rec.text === undefined || blank(rec.text)) return null;
    return { ...v, text: rec.text };
  }
  const known = new Set(optionsOf(q).map((o) => o.id));
  const ids = (rec.option_ids ?? []).filter((id) => known.has(id));
  if (ids.length === 0 || ids.length !== (rec.option_ids ?? []).length) return null;
  if (q.type !== "multiple" && ids.length !== 1) return null;
  return { ...v, options: [...ids], other: false, otherText: "" };
}

/** Whether the question's choice is already exactly Claude's recommendation (its "Use this" then has nothing to do). */
export function usesRecommendation(
  q: DecisionQuestion,
  rec: Recommendation | null,
  v: QuestionValue,
): boolean {
  const r = recommendedValue(q, rec, v);
  if (!r) return false;
  if (q.type === "text") return v.text === r.text;
  return (
    !v.other &&
    v.options.length === r.options.length &&
    r.options.every((id) => v.options.includes(id))
  );
}

/** Nothing chosen or written for the question yet (a comment alone does not count): "Use Claude's recommendations"
 * fills only these. */
export function choiceEmpty(v: QuestionValue): boolean {
  return v.options.length === 0 && !v.other && blank(v.text);
}

/** The questions "Use Claude's recommendations for the unanswered questions" would fill: those with nothing chosen
 * yet whose recommendation fits. */
export function recommendable(decision: DecisionFile, values: FormValues): DecisionQuestion[] {
  return decision.questions.filter((q) => {
    const v = valueOf(values, q);
    const rec = decision.recommendation.find((r) => r.question_id === q.id) ?? null;
    return choiceEmpty(v) && recommendedValue(q, rec, v) !== null;
  });
}

/** `values` with Claude's recommendation taken for every question in `recommendable` — nothing else changes. */
export function withRecommendations(decision: DecisionFile, values: FormValues): FormValues {
  const out: FormValues = idRecord(values);
  for (const q of recommendable(decision, values)) {
    const rec = decision.recommendation.find((r) => r.question_id === q.id) ?? null;
    const next = recommendedValue(q, rec, valueOf(values, q));
    if (next) out[q.id] = next;
  }
  return out;
}

/** One question's state: answered (§5.3), and the message to show — an error the user must fix, or a hint of what
 * is still missing (`missing`: a required question not answered yet; not an error until the user tries to save). */
export interface QuestionCheck {
  answered: boolean;
  /** Nothing in it at all (an optional question left alone). */
  empty: boolean;
  error: string | null;
  missing: string | null;
}

export function checkQuestion(q: DecisionQuestion, v: QuestionValue): QuestionCheck {
  let error: string | null = null;
  let answered = false;
  const hasComment = !blank(v.comment);
  if (hasComment && bytes(v.comment) > MAX_TEXT_BYTES) error = "The comment is too long (16 KB).";
  else if (hasComment && CONTROL.test(v.comment))
    error = "The comment holds control characters; remove them.";
  const otherGiven = v.other && !blank(v.otherText);
  if (v.other && !error) {
    if (blank(v.otherText)) error = "Write your own answer, or choose an option instead.";
    else if (bytes(v.otherText) > MAX_TEXT_BYTES) error = "Your own answer is too long (16 KB).";
    else if (CONTROL.test(v.otherText))
      error = "Your own answer holds control characters; remove them.";
  }
  switch (q.type) {
    case "single":
    case "yes_no":
      answered = (v.options.length === 1 && !v.other) || (v.options.length === 0 && otherGiven);
      break;
    case "multiple": {
      const n = v.options.length;
      if (n > q.max_select && !error) error = `Choose at most ${q.max_select}.`;
      answered = otherGiven ? n <= q.max_select : n >= q.min_select && n <= q.max_select && n > 0;
      if (!answered && !error && n > 0 && n < q.min_select && !v.other)
        error = `Choose at least ${q.min_select} (${n} chosen).`;
      break;
    }
    case "text": {
      const len = charCount(v.text);
      if (!blank(v.text)) {
        if (len > q.max_length && !error)
          error = `Too long: ${len} of at most ${q.max_length} characters.`;
        else if (!q.multiline && v.text.includes("\n") && !error)
          error = "One line only: remove the line breaks.";
        else if (CONTROL.test(v.text) && !error)
          error = "The text holds control characters; remove them.";
      }
      answered = !blank(v.text) && error === null;
      break;
    }
  }
  if (error) answered = false;
  const empty =
    v.options.length === 0 && !v.other && blank(v.text) && blank(v.otherText) && !hasComment;
  const missing =
    !answered && !error && q.required
      ? q.type === "text"
        ? "Required: write your answer."
        : q.type === "multiple" && q.min_select > 1
          ? `Required: choose at least ${q.min_select}.`
          : "Required: choose an answer."
      : null;
  // An optional question with only a comment is fine (§5.3); one with a partial choice is not.
  if (!q.required && !answered && !error && !empty && !onlyComment(v))
    return { answered, empty, error: "Finish this answer or clear it.", missing: null };
  return { answered, empty, error, missing };
}

function onlyComment(v: QuestionValue): boolean {
  return v.options.length === 0 && !v.other && blank(v.text);
}

/** The whole form: each question's check, and whether it can be saved. */
export function checkForm(decision: DecisionFile, values: FormValues) {
  const checks = decision.questions.map((q) => checkQuestion(q, valueOf(values, q)));
  const missing = checks.filter((c) => c.missing !== null).length;
  const errors = checks.filter((c) => c.error !== null).length;
  return { checks, missing, errors, ok: missing === 0 && errors === 0 };
}

/** The note (a correction's reason): its problem, if any. */
export function checkNote(note: string): string | null {
  if (bytes(note) > MAX_TEXT_BYTES) return "The reason is too long (16 KB).";
  if (CONTROL.test(note)) return "The reason holds control characters; remove them.";
  return null;
}

/** The answer file's `answers` (§5.2): one entry per question with anything in it, fields only where they belong;
 * an optional question left alone is not listed. */
export function toAnswers(decision: DecisionFile, values: FormValues): DecisionQuestionAnswer[] {
  const out: DecisionQuestionAnswer[] = [];
  for (const q of decision.questions) {
    const v = valueOf(values, q);
    const a: DecisionQuestionAnswer = { question_id: q.id };
    if (q.type === "text") {
      if (!blank(v.text)) a.text = v.text;
    } else {
      const order = optionsOf(q).map((o) => o.id);
      const ids = order.filter((id) => v.options.includes(id));
      if (ids.length > 0) a.option_ids = ids;
      if (v.other && !blank(v.otherText) && q.allow_other) a.other_text = v.otherText;
    }
    if (!blank(v.comment)) a.comment = v.comment;
    if (Object.keys(a).length > 1) out.push(a);
  }
  return out;
}

/** The answer to one question in words, for the confirmation ("Rust; Other: Zig"). */
export function answerWords(q: DecisionQuestion, a: DecisionQuestionAnswer | undefined): string {
  if (!a) return "Not answered";
  if (q.type === "text") return a.text ?? "Not answered";
  const labels = (a.option_ids ?? []).map(
    (id) => optionsOf(q).find((o) => o.id === id)?.label ?? id,
  );
  if (a.other_text !== undefined) labels.push(`Other: ${a.other_text}`);
  return labels.length > 0 ? labels.join(", ") : "Not answered";
}
