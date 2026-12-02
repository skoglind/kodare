// T-INV-70 (STAB-24) — one question card on its own (T-M7-03, T-M7-04): each question kind's head, the read-only
// card unanswered and answered (chosen options, Other's text, the text answer, the comment), its keyboard that moves
// but never chooses, and the answer form's inputs, the selection cap and the locked state. DecisionView.test.tsx and
// AnswerForm.test.tsx cover the cards inside the whole view and form.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { DecisionQuestionAnswer } from "../../../ipc/types";
import { decisionFile } from "../../../test/decisionFixtures";
import { checkQuestion, EMPTY_VALUE, type QuestionValue } from "./answerRules";
import { QuestionCard } from "./QuestionCard";

const decision = decisionFile();
const question = (id: string) => {
  const i = decision.questions.findIndex((q) => q.id === id);
  return { q: decision.questions[i]!, i };
};

/** A read-only card: the active answer to it, if any. */
function readOnly(id: string, answer: DecisionQuestionAnswer | null = null, answered = false) {
  const { q, i } = question(id);
  render(
    <QuestionCard
      decision={decision}
      question={q}
      index={i}
      answer={answer}
      answered={answered}
      links={{}}
    />,
  );
  return screen.getByRole("region", { name: q.prompt });
}

/** An editable card holding its value; `onNext` and every change are recorded. */
function editable(id: string, opts: { locked?: boolean; value?: Partial<QuestionValue> } = {}) {
  const { q, i } = question(id);
  const onNext = vi.fn();
  const changes: QuestionValue[] = [];
  function Harness() {
    const [value, setValue] = useState<QuestionValue>({ ...EMPTY_VALUE, ...opts.value });
    return (
      <QuestionCard
        decision={decision}
        question={q}
        index={i}
        answer={null}
        answered={false}
        links={{}}
        edit={{
          value,
          check: checkQuestion(q, value),
          tried: false,
          locked: opts.locked ?? false,
          onChange: (v) => {
            changes.push(v);
            setValue(v);
          },
          onNext,
        }}
      />
    );
  }
  render(<Harness />);
  return { card: screen.getByRole("region", { name: q.prompt }), onNext, changes };
}

describe("QuestionCard, read-only", () => {
  it.each([
    ["format", "Format", "Question 1 of 4", "Choose one, or write your own", "Required"],
    ["targets", "Targets", "Question 2 of 4", "Choose 1–2", "Required"],
    ["compress", "Compress", "Question 3 of 4", "Yes or no", "Optional"],
    [
      "naming",
      "File name",
      "Question 4 of 4",
      "Free text, one line, up to 200 characters",
      "Required",
    ],
  ])("%s: the head says what it asks for", (id, chip, number, kind, required) => {
    const card = readOnly(id);
    for (const text of [chip, number, kind, required])
      expect(within(card).getByText(text)).toBeInTheDocument();
  });

  it("an unanswered single choice: the recommended option marked, nothing chosen, Other offered", () => {
    const card = readOnly("format");
    const group = within(card).getByRole("radiogroup");
    expect(group).toHaveAttribute("aria-readonly", "true");
    const json = within(card).getByRole("radio", { name: "JSON, recommended by Claude" });
    expect(json).toHaveAttribute("aria-checked", "false");
    expect(within(card).getByRole("radio", { name: "CSV" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(within(card).getByText("You can write your own answer.")).toBeInTheDocument();
    expect(within(card).getByRole("note", { name: "Claude's recommendation" })).toHaveTextContent(
      "Claude recommends JSON",
    );
  });

  it("an answer marks the chosen options and shows Other's text and the comment", () => {
    const card = readOnly(
      "targets",
      { question_id: "targets", option_ids: ["disk", "email"], comment: "Mail only drafts." },
      true,
    );
    const boxes = within(card).getAllByRole("checkbox");
    expect(
      boxes.map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-checked")]),
    ).toEqual([
      ["Local disk, recommended by Claude, chosen", "true"],
      ["Clipboard", "false"],
      ["E-mail draft, chosen", "true"],
    ]);
    for (const b of boxes) expect(b).toHaveAttribute("aria-readonly", "true");
    expect(within(card).getByText("Mail only drafts.")).toBeInTheDocument();

    const other = readOnly("format", { question_id: "format", other_text: "Parquet" }, true);
    expect(within(other).getByText("Parquet")).toBeInTheDocument();
    expect(within(other).getByText("Chosen")).toBeInTheDocument();
  });

  it("a text answer is shown as written; an optional question left out says so", () => {
    expect(
      within(readOnly("naming", { question_id: "naming", text: "r-{date}" }, true)).getByLabelText(
        "Answer",
      ),
    ).toHaveTextContent("r-{date}");
    cleanup();
    expect(within(readOnly("naming")).getByText("Example: report-{date}.json")).toBeInTheDocument();
    expect(within(readOnly("compress", null, true)).getByText("Not answered.")).toBeInTheDocument();
  });

  it("the keys move between the options and choose nothing", () => {
    const card = readOnly("format");
    const [json, csv] = within(card).getAllByRole("radio");
    // The tab stop starts on the recommended option with a preview.
    expect(json).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(json!, { key: "ArrowDown" });
    expect(csv).toHaveFocus();
    expect(csv).toHaveAttribute("tabindex", "0");
    for (const key of [" ", "Enter", "1"]) fireEvent.keyDown(csv!, { key });
    for (const r of within(card).getAllByRole("radio"))
      expect(r).toHaveAttribute("aria-checked", "false");
    expect(within(card).queryByRole("textbox")).toBeNull();
    expect(within(card).queryByRole("button")).toBeNull();
  });

  it("hovering an option shows its preview but leaves the keyboard's place (WB-44, T-INV-46)", () => {
    const card = readOnly("format");
    const [json, csv] = within(card).getAllByRole("radio");
    json!.focus();
    fireEvent.mouseEnter(csv!);
    // The pointed option's preview shows; the tab stop stays on the focused one.
    expect(within(card).getByText(/^Preview · CSV/)).toBeInTheDocument();
    expect(csv).toHaveClass("decision-opt--current");
    expect(json).toHaveAttribute("tabindex", "0");
    expect(csv).toHaveAttribute("tabindex", "-1");
    // The arrows go on from the focused option, and its preview comes back with the key.
    fireEvent.keyDown(json!, { key: "ArrowDown" });
    expect(csv).toHaveFocus();
    fireEvent.mouseEnter(json!);
    fireEvent.keyDown(csv!, { key: "ArrowUp" });
    expect(json).toHaveFocus();
    expect(within(card).getByText(/^Preview · JSON/)).toBeInTheDocument();
  });
});

describe("QuestionCard, the answer form", () => {
  it("a number key picks the n-th row of a single choice and goes on", () => {
    const { card, onNext } = editable("format");
    const [json, csv] = within(card).getAllByRole("radio");
    expect(csv).toHaveAttribute("aria-keyshortcuts", "2");
    fireEvent.keyDown(json!, { key: "2" });
    expect(csv).toHaveAttribute("aria-checked", "true");
    expect(onNext).toHaveBeenCalledWith("space");
  });

  it("Other opens its field; a yes/no question offers Yes and No", () => {
    const { card } = editable("format");
    fireEvent.click(within(card).getByRole("radio", { name: "Other: write your own answer" }));
    expect(within(card).getByRole("textbox", { name: "Your own answer" })).toBeInTheDocument();
    const yesNo = editable("compress").card;
    expect(
      within(yesNo)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Yes1", "No2"]);
  });

  it("a multiple choice stops at its maximum: the other rows are disabled", () => {
    const { card } = editable("targets");
    const [disk, clipboard, email] = within(card).getAllByRole("checkbox");
    fireEvent.click(disk!);
    fireEvent.click(clipboard!);
    expect(email).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(email!);
    expect(email).toHaveAttribute("aria-checked", "false");
    expect(within(card).getByText("✓ Answered")).toBeInTheDocument();
  });

  it("a text question counts its characters against the limit", () => {
    const { card } = editable("naming");
    const input = within(card).getByRole("textbox");
    fireEvent.change(input, { target: { value: "report" } });
    expect(within(card).getByText("6 / 200")).toBeInTheDocument();
  });

  it("locked (saving or saved): no input changes anything", () => {
    const { card, changes, onNext } = editable("format", {
      locked: true,
      value: { options: ["json"] },
    });
    const [json, csv] = within(card).getAllByRole("radio");
    expect(within(card).getByRole("radiogroup")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(csv!);
    fireEvent.keyDown(json!, { key: "2" });
    fireEvent.keyDown(json!, { key: "Enter" });
    expect(changes).toEqual([]);
    expect(onNext).not.toHaveBeenCalled();
    expect(json).toHaveAttribute("aria-checked", "true");
    expect(within(card).getByRole("button", { name: "+ Add a comment" })).toBeDisabled();
  });
});
