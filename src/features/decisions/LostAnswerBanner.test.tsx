import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { detailOf, storeWith, version } from "../../test/decisionFixtures";
import { DecisionView } from "./DecisionView";

it("a decision whose saved answer was removed or changed outside Kodare says which version counts now", async () => {
  const d = detailOf({
    status: "answered",
    activeVersion: 1,
    answers: [version(1, "active")],
    recordedAnswersLost: [
      {
        version: 2,
        file: "DEC-000012.answer.2.yaml",
        recordedAt: "2026-11-29T09:02:11.000Z",
        changed: false,
      },
    ],
  });
  const { store } = storeWith([d]);
  render(<DecisionView projectId="p1" decisionId={d.id} decisions={store} links={{}} />);
  expect(await screen.findByText(/^Your saved answer was changed or removed/)).toBeInTheDocument();
  expect(screen.getByText(/missing, so version 1 counts again/)).toBeInTheDocument();
});
