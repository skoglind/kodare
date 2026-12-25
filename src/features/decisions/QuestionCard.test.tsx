import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { decisionFile } from "../../test/decisionFixtures";
import { checkQuestion, EMPTY_VALUE, type QuestionValue } from "./answerRules";
import type { DecisionLinks } from "./DecisionView";
import { QuestionCard } from "./QuestionCard";

const decision = decisionFile();
const format = decision.questions.find((q) => q.id === "format")!;

function show({
  locked = false,
  links = {},
  rationale = "",
}: { locked?: boolean; links?: DecisionLinks; rationale?: string } = {}) {
  const changes: QuestionValue[] = [];
  const recommendation = [{ question_id: "format", option_ids: ["json"], rationale }];
  function Harness() {
    const [value, setValue] = useState<QuestionValue>(EMPTY_VALUE);
    return (
      <QuestionCard
        projectId="p1"
        decision={{ ...decision, recommendation }}
        question={format}
        index={0}
        answer={null}
        answered={false}
        links={links}
        edit={{
          value,
          check: checkQuestion(format, value),
          tried: false,
          locked,
          onChange: (v) => {
            changes.push(v);
            setValue(v);
          },
          onNext: vi.fn(),
        }}
      />
    );
  }
  render(<Harness />);
  const card = screen.getByRole("region", { name: format.prompt });
  const [json, csv] = within(card).getAllByRole("radio") as [HTMLElement, HTMLElement];
  return { card, json, csv, changes };
}

afterEach(() => vi.restoreAllMocks());

it("while it is saved, and after, no input changes the answer", () => {
  const { json, csv, changes } = show({ locked: true });
  fireEvent.click(csv);
  fireEvent.keyDown(json, { key: "2" });
  fireEvent.keyDown(json, { key: "Enter" });
  expect(changes).toEqual([]);
});

it("a click or Enter on a link in an option's text does not choose the option", () => {
  const open = vi.fn();
  const items = {
    can: (name: string) => name === "TASK-000004",
    title: () => "Add the flag",
    open,
    subscribe: () => () => undefined,
  };
  const { json, changes } = show({ links: { items }, rationale: "TASK-000004 needs it." });
  const link = json.querySelector(".decision-opt__rec")!.shadowRoot!.querySelector("a")!;
  fireEvent.keyDown(link, { key: "Enter", composed: true });
  fireEvent.click(link, { composed: true });
  expect(open).toHaveBeenCalledWith("TASK-000004");
  expect(changes).toEqual([]);
});

it("in a narrow window no option moves under the pointer before the click is finished", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 484, 300),
  );
  const { card, json, csv } = show();
  /** The option that the preview is under. */
  const under = () =>
    card.querySelector(".decision-q__preview--inline")?.previousElementSibling ?? null;
  expect(under()).toBe(json);
  fireEvent.mouseEnter(csv);
  fireEvent.mouseDown(csv);
  act(() => csv.focus());
  expect(under()).toBe(json);
  fireEvent.mouseUp(csv);
  fireEvent.click(csv);
  expect(csv).toBeChecked();
  expect(under()).toBe(csv);
});
