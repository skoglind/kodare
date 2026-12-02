// T-M7-04 — the answer form's rules (decision protocol §5.2, §5.3), the same cases the backend's validator decides
// (kodare_core::decisions::validate; the Rust fixtures under src-tauri/tests/fixtures/decisions): answered-ness per
// type, `min_select` / `max_select`, "Other", `max_length`, one line, comments, and the `answers` written.
import { describe, expect, it } from "vitest";
import type { DecisionQuestion } from "../../../ipc/types";
import { decisionFile } from "../../../test/decisionFixtures";
import {
  answerWords,
  checkForm,
  checkNote,
  checkQuestion,
  choiceEmpty,
  EMPTY_VALUE,
  idRecord,
  MAX_TEXT_BYTES,
  own,
  pick,
  recommendable,
  recommendedValue,
  setOther,
  toAnswers,
  toggle,
  usesRecommendation,
  valueOf,
  valuesFrom,
  withRecommendations,
  type QuestionValue,
  type Recommendation,
} from "./answerRules";

const f = decisionFile();
const q = (id: string) => f.questions.find((x) => x.id === id)!;
const v = (extra: Partial<QuestionValue>): QuestionValue => ({ ...EMPTY_VALUE, ...extra });
const multi: DecisionQuestion = {
  id: "m",
  header: "M",
  prompt: "Pick",
  type: "multiple",
  required: true,
  allow_other: true,
  min_select: 2,
  max_select: 3,
  options: ["a", "b", "c", "d"].map((id) => ({ id, label: id.toUpperCase() })),
};
const multiline: DecisionQuestion = {
  id: "t",
  header: "T",
  prompt: "Say",
  type: "text",
  required: false,
  multiline: true,
  max_length: 10,
};

describe("checkQuestion: answered-ness per type (§5.3)", () => {
  it.each<[string, DecisionQuestion, Partial<QuestionValue>, boolean, string | null]>([
    // single (format: allow_other)
    ["single: nothing", q("format"), {}, false, null],
    ["single: one option", q("format"), { options: ["json"] }, true, null],
    ["single: Other with text", q("format"), { other: true, otherText: "YAML" }, true, null],
    [
      "single: Other without text",
      q("format"),
      { other: true, otherText: "  " },
      false,
      "Write your own",
    ],
    // multiple (targets: 1..2, no other)
    ["multiple: none", q("targets"), {}, false, null],
    ["multiple: one", q("targets"), { options: ["disk"] }, true, null],
    ["multiple: two", q("targets"), { options: ["disk", "email"] }, true, null],
    [
      "multiple: over max",
      q("targets"),
      { options: ["disk", "email", "clipboard"] },
      false,
      "at most 2",
    ],
    // multiple with min 2 and Other
    ["multiple: under min", multi, { options: ["a"] }, false, "at least 2"],
    ["multiple: min reached", multi, { options: ["a", "b"] }, true, null],
    ["multiple: Other alone", multi, { other: true, otherText: "e" }, true, null],
    [
      "multiple: Other with one option",
      multi,
      { options: ["a"], other: true, otherText: "e" },
      true,
      null,
    ],
    // yes_no (compress: optional, no other)
    ["yes_no: yes", q("compress"), { options: ["yes"] }, true, null],
    ["yes_no: nothing (optional)", q("compress"), {}, false, null],
    // text (naming: one line, max 200)
    ["text: written", q("naming"), { text: "report-{date}" }, true, null],
    ["text: blank", q("naming"), { text: "   " }, false, null],
    [
      "text: too long",
      q("naming"),
      { text: "x".repeat(201) },
      false,
      "Too long: 201 of at most 200",
    ],
    [
      "text: a line break in a one-line field",
      q("naming"),
      { text: "a\nb" },
      false,
      "One line only",
    ],
    ["text: control characters", q("naming"), { text: "a\u0007b" }, false, "control characters"],
    ["text: C1 controls (SEC-17)", q("naming"), { text: "a\u009bb" }, false, "control characters"],
    ["text: DEL (SEC-17)", q("naming"), { text: "a\u007fb" }, false, "control characters"],
    ["text: several lines allowed", multiline, { text: "a\nb" }, true, null],
    [
      "text: max length counts characters, not bytes",
      multiline,
      { text: "ååååååååå😀" },
      true,
      null,
    ],
    // comments
    ["a comment alone answers nothing", q("naming"), { comment: "hm" }, false, null],
    [
      "an optional question with only a comment is fine",
      q("compress"),
      { comment: "hm" },
      false,
      null,
    ],
    [
      "a comment over 16 KiB",
      q("format"),
      { options: ["json"], comment: "x".repeat(MAX_TEXT_BYTES + 1) },
      false,
      "comment is too long",
    ],
  ])("%s", (_name, question, value, answered, error) => {
    const c = checkQuestion(question, v(value));
    expect(c.answered).toBe(answered);
    if (error === null) expect(c.error).toBeNull();
    else expect(c.error).toContain(error);
  });

  it("says what a required question still needs, and nothing for an optional one", () => {
    expect(checkQuestion(q("format"), v({})).missing).toBe("Required: choose an answer.");
    expect(checkQuestion(q("naming"), v({})).missing).toBe("Required: write your answer.");
    expect(checkQuestion(multi, v({})).missing).toBe("Required: choose at least 2.");
    expect(checkQuestion(q("compress"), v({})).missing).toBeNull();
    expect(checkQuestion(q("compress"), v({})).empty).toBe(true);
  });
});

describe("the choice helpers", () => {
  it("picks one option, toggles within max_select, and switches Other", () => {
    expect(pick(v({ other: true, otherText: "x" }), "csv")).toMatchObject({
      options: ["csv"],
      other: false,
    });
    let x = toggle(v({}), "a", 2);
    x = toggle(x, "b", 2);
    expect(toggle(x, "c", 2).options).toEqual(["a", "b"]);
    expect(toggle(x, "a", 2).options).toEqual(["b"]);
    expect(setOther(v({ options: ["json"] }), true, false)).toMatchObject({
      options: [],
      other: true,
    });
    expect(setOther(v({ options: ["a"] }), true, true)).toMatchObject({
      options: ["a"],
      other: true,
    });
  });
});

describe("toAnswers and valuesFrom", () => {
  it("writes only what belongs to each type, in option order, and leaves untouched optional questions out", () => {
    const values = valuesFrom(f, null);
    values.format = v({ options: ["csv"], other: false, otherText: "stale", comment: "  " });
    values.targets = v({ options: ["email", "disk"], comment: "Small ones only." });
    values.naming = v({ text: "r-{date}" });
    expect(toAnswers(f, values)).toEqual([
      { question_id: "format", option_ids: ["csv"] },
      { question_id: "targets", option_ids: ["disk", "email"], comment: "Small ones only." },
      { question_id: "naming", text: "r-{date}" },
    ]);
    expect(checkForm(f, values).ok).toBe(true);
  });

  it("fills a form from an answer (a correction, a proposal) and back unchanged", () => {
    const answers = [
      { question_id: "format", other_text: "YAML", comment: "Readable." },
      { question_id: "targets", option_ids: ["disk"] },
      { question_id: "compress", option_ids: ["no"] },
      { question_id: "naming", text: "x" },
    ];
    const values = valuesFrom(f, answers);
    expect(values.format).toMatchObject({ other: true, otherText: "YAML", commentOpen: true });
    expect(toAnswers(f, values)).toEqual(answers);
    expect(answerWords(q("format"), answers[0])).toBe("Other: YAML");
    expect(answerWords(q("compress"), answers[2])).toBe("No");
    expect(answerWords(q("compress"), undefined)).toBe("Not answered");
  });

  it("counts what is missing and what is wrong for the whole form", () => {
    const values = valuesFrom(f, null);
    values.targets = v({ options: ["disk", "email", "clipboard"] });
    const c = checkForm(f, values);
    expect(c).toMatchObject({ missing: 2, errors: 1, ok: false });
  });

  it("checks a correction's reason", () => {
    expect(checkNote("")).toBeNull();
    expect(checkNote("x".repeat(MAX_TEXT_BYTES + 1))).toContain("too long");
  });
});

describe("question ids that are Object.prototype's names (the constructor render error, 2026-11-30)", () => {
  // A valid protocol id (`[a-z][a-z0-9_]*`). Kodare freezes Object.prototype, so a plain {} cannot take such a key,
  // and reading it from one returns the prototype's function.
  const named = (id: string): DecisionQuestion => ({
    id,
    header: id,
    prompt: "Pick",
    type: "single",
    required: true,
    allow_other: false,
    options: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
  });
  const g = {
    ...f,
    questions: [named("constructor"), named("tostring"), named("valueOf")],
    recommendation: [{ question_id: "constructor", option_ids: ["b"], rationale: "B." }],
  };

  it("fills, reads and answers such questions like any other", () => {
    const empty = valuesFrom(g, null);
    expect(Object.getPrototypeOf(empty)).toBeNull();
    expect(valueOf(empty, g.questions[0]!)).toEqual(EMPTY_VALUE);
    const filled = valuesFrom(g, [{ question_id: "constructor", option_ids: ["a"] }]);
    expect(valueOf(filled, g.questions[0]!).options).toEqual(["a"]);
    // Not even a key: nothing from the prototype.
    expect(valueOf(idRecord(), named("constructor"))).toEqual(EMPTY_VALUE);
    expect(valueOf({} as Record<string, QuestionValue>, named("constructor"))).toEqual(EMPTY_VALUE);
    const withRec = withRecommendations(g, empty);
    expect(Object.getPrototypeOf(withRec)).toBeNull();
    expect(valueOf(withRec, g.questions[0]!).options).toEqual(["b"]);
    expect(toAnswers(g, filled)).toEqual([{ question_id: "constructor", option_ids: ["a"] }]);
  });

  it("idRecord and own: no prototype, only own entries", () => {
    const r = idRecord({ x: 1 });
    expect(Object.getPrototypeOf(r)).toBeNull();
    expect(own(r, "x")).toBe(1);
    expect(own(r, "constructor")).toBeUndefined();
    expect(own({} as Record<string, number>, "toString")).toBeUndefined();
    expect(own(undefined, "x")).toBeUndefined();
    // Assigning a prototype name works on it even with a frozen prototype chain (it has none).
    Object.freeze(r);
    const fresh = idRecord<number>();
    const key: string = "constructor";
    fresh[key] = 3;
    expect(own(fresh, key)).toBe(3);
  });
});

describe("Claude's recommendation as the user's choice (T-INV-48, WB-43)", () => {
  const rec = (question_id: string, extra: Partial<Recommendation>): Recommendation => ({
    question_id,
    rationale: "why",
    ...extra,
  });

  it("takes the recommended option(s) or text, keeps the comment, drops Other", () => {
    const withOther = v({ other: true, otherText: "YAML", comment: "c" });
    expect(
      recommendedValue(q("format"), rec("format", { option_ids: ["json"] }), withOther),
    ).toEqual(v({ options: ["json"], comment: "c" }));
    expect(
      recommendedValue(multi, rec("m", { option_ids: ["a", "c"] }), v({ options: ["b"] })),
    ).toEqual(v({ options: ["a", "c"] }));
    expect(recommendedValue(q("naming"), rec("naming", { text: "r-{date}" }), v({}))).toEqual(
      v({ text: "r-{date}" }),
    );
  });

  it("is nothing when the recommendation does not fit", () => {
    expect(recommendedValue(q("format"), null, v({}))).toBeNull();
    expect(
      recommendedValue(q("format"), rec("format", { option_ids: ["nope"] }), v({})),
    ).toBeNull();
    expect(
      recommendedValue(q("format"), rec("format", { option_ids: ["json", "csv"] }), v({})),
    ).toBeNull();
    expect(recommendedValue(q("naming"), rec("naming", { text: "  " }), v({}))).toBeNull();
    expect(recommendedValue(q("naming"), rec("naming", { option_ids: ["x"] }), v({}))).toBeNull();
  });

  it("knows when the choice already is the recommendation", () => {
    const r = rec("m", { option_ids: ["a", "c"] });
    expect(usesRecommendation(multi, r, v({ options: ["c", "a"] }))).toBe(true);
    expect(usesRecommendation(multi, r, v({ options: ["a"] }))).toBe(false);
    expect(usesRecommendation(multi, r, v({ options: ["a", "c"], other: true }))).toBe(false);
  });

  it("fills only the questions with nothing chosen yet; a comment alone counts as nothing", () => {
    const values = {
      format: v({ comment: "just a note" }),
      targets: v({ options: ["clipboard"] }),
    };
    expect(choiceEmpty(values.format)).toBe(true);
    expect(recommendable(f, values).map((x) => x.id)).toEqual(["format"]);
    const out = withRecommendations(f, values);
    expect(out.format).toEqual(v({ options: ["json"], comment: "just a note" }));
    expect(out.targets).toBe(values.targets);
    expect(out.compress).toBeUndefined();
    // Nothing is filled before it is asked for: the fresh values hold no recommendation (REQ-DEC-05).
    expect(Object.values(valuesFrom(f, null)).every(choiceEmpty)).toBe(true);
  });
});
