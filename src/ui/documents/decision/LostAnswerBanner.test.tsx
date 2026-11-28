// T-M6-08, F-M6-04 — an answer version saved in Kodare that is gone or changed is a warning in the decision view.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { detailOf, storeWith, version } from "../../../test/decisionFixtures";
import { DecisionView } from "./DecisionView";
import { lostAnswerText } from "./LostAnswerBanner";
import { dateText } from "./render";

const AT = "2026-11-29T09:02:11.000Z";

describe("LostAnswerBanner", () => {
  it("warns in the decision view that the correction saved in Kodare is missing and the earlier answer is active again", async () => {
    const d = detailOf({
      status: "answered",
      activeVersion: 1,
      unansweredRequired: 0,
      answers: [version(1, "active")],
      provenance: [{ version: 1, provenance: "external", recordedAt: null }],
      recordedAnswersLost: [
        { version: 2, file: "DEC-000012.answer.2.yaml", recordedAt: AT, changed: false },
      ],
    });
    const { store } = storeWith([d]);
    render(<DecisionView projectId="p1" decisionId={d.id} decisions={store} links={{}} />);
    await screen.findByRole("heading", { level: 2 });
    const banner = screen
      .getAllByRole("alert")
      .find((el) => el.textContent?.includes("An answer you saved is missing"));
    expect(banner).toBeDefined();
    expect(banner).toHaveTextContent(
      `Answer version 2 that you saved in Kodare on ${dateText(AT)} is missing — the earlier answer (version 1) is active again.`,
    );
  });

  it("shows nothing when no recorded answer is lost", async () => {
    const d = detailOf({});
    const { store } = storeWith([d]);
    render(<DecisionView projectId="p1" decisionId={d.id} decisions={store} links={{}} />);
    await screen.findByRole("heading", { level: 2 });
    expect(screen.queryByText(/that you saved in Kodare/)).toBeNull();
  });

  it("words a changed file, a lost only answer and a lost earlier version", () => {
    const lost = { version: 2, file: "DEC-000012.answer.2.yaml", recordedAt: AT, changed: false };
    expect(lostAnswerText({ ...lost, changed: true }, 2)).toMatch(
      /^Answer version 2 that you saved in Kodare on .* was changed in decisions\/ after it was saved/,
    );
    expect(lostAnswerText({ ...lost, version: 1 }, null)).toMatch(
      /is missing — the decision has no valid answer now\.$/,
    );
    expect(lostAnswerText({ ...lost, version: 1 }, 2)).toMatch(/version 1 .* is missing\.$/);
  });
});
