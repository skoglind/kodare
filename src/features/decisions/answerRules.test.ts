import { describe, expect, it } from "vitest";
import type { DecisionQuestion, DecisionQuestionAnswer } from "../../ipc/types";
import { caseText, type CaseText } from "../../test/cases";
import { decisionFile } from "../../test/decisionFixtures";
import table from "./answer.cases.json";
import {
  checkForm,
  EMPTY_VALUE,
  setOther,
  toAnswers,
  valueOf,
  valuesFrom,
  withRecommendations,
  type QuestionValue,
} from "./answerRules";

const f = decisionFile();
const v = (extra: Partial<QuestionValue>): QuestionValue => ({ ...EMPTY_VALUE, ...extra });

// The backend reads the same table: `kodare-core/tests/validate.rs`.
describe("an answer can be saved exactly when the backend takes it", () => {
  type Texts = Partial<Record<"text" | "other_text" | "comment", CaseText>>;

  it.each(table.cases)("$name", ({ question, answer, ok }) => {
    const asked = table.questions.find((x) => x.id === question)!;
    const decision = decisionFile({
      questions: [
        { required: true, allow_other: false, options: [], ...asked } as DecisionQuestion,
      ],
    });
    const entry: DecisionQuestionAnswer[] = [];
    if (answer) {
      const { text, other_text, comment } = answer as Texts;
      entry.push({
        question_id: question,
        ...("option_ids" in answer && { option_ids: answer.option_ids }),
        ...(text !== undefined && { text: caseText(text) }),
        ...(other_text !== undefined && { other_text: caseText(other_text) }),
        ...(comment !== undefined && { comment: caseText(comment) }),
      });
    }
    const values = valuesFrom(decision, entry);
    expect(checkForm(decision, values).ok).toBe(ok);
    if (ok) expect(toAnswers(decision, values)).toEqual(entry);
  });
});

it("an own answer takes the place of a single choice's option, and is added where several may be chosen", () => {
  const chosen = v({ options: ["json"] });
  expect(setOther(chosen, true, false)).toMatchObject({ options: [], other: true });
  expect(setOther(chosen, true, true)).toMatchObject({ options: ["json"], other: true });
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
  });
});

describe("question ids that are Object.prototype's names", () => {
  // A valid protocol id (`[a-z][a-z0-9_]*`). Kodare freezes Object.prototype, so a plain {} cannot
  // take such a key, and reading it from one returns the prototype's function.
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
    questions: [named("constructor"), named("valueOf")],
    recommendation: [{ question_id: "constructor", option_ids: ["b"], rationale: "B." }],
  };

  it("fills, reads and answers such questions like any other", () => {
    const [q] = g.questions;
    const empty = valuesFrom(g, null);
    expect(valueOf(empty, q!)).toEqual(EMPTY_VALUE);
    expect(valueOf({} as Record<string, QuestionValue>, q!)).toEqual(EMPTY_VALUE);
    expect(Object.getPrototypeOf(empty)).toBeNull();
    const recommended = withRecommendations(g, empty);
    expect(Object.getPrototypeOf(recommended)).toBeNull();
    expect(valueOf(recommended, q!).options).toEqual(["b"]);
    const answers = [{ question_id: "constructor", option_ids: ["a"] }];
    expect(toAnswers(g, valuesFrom(g, answers))).toEqual(answers);
  });
});

describe("Claude's recommendation as the user's choice", () => {
  it("fills only the questions with nothing chosen yet; a comment alone counts as nothing", () => {
    const values = {
      format: v({ comment: "just a note" }),
      targets: v({ options: ["clipboard"] }),
    };
    const out = withRecommendations(f, values);
    expect(out.format).toEqual(v({ options: ["json"], comment: "just a note" }));
    expect(out.targets).toBe(values.targets);
    expect(out.compress).toBeUndefined();
  });
});
