// T-M7-04 — the answer form in the decision view (AC-M7-05, -06, -09, -10; D-163, D-164): inputs for every question
// type, validation, the recommendation never pre-selected, a keyboard-only path through the confirmation, the
// confirmation that cannot be skipped, one save, every outcome kind, the correction pre-filled with its reason, drafts
// kept across a tab switch, and a focus ring on every focusable element.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DecisionAnswerOutcome, DecisionDetail } from "../../../ipc/types";
import { detailOf, storeWith, version } from "../../../test/decisionFixtures";
import { registerRowFocus } from "../../../widgets/decisions/focusReturn";
import { DecisionView } from "./DecisionView";
import { createDecisionDrafts } from "./drafts";
import { clearSelection, mouseClick, selectText } from "../../../test/selection";
import { atRest, hasGlobalRing, outlineRules, STYLE_SHEETS } from "../../../test/focusRing";

/** A file of the repository as text (node:fs, which the app's types do not know; vitest drops `?raw` CSS). */
const readText = async (path: string): Promise<string> => {
  const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
    readFileSync(p: string, enc: string): string;
  };
  return fs.readFileSync(path, "utf8");
};

const ANSWERED: DecisionAnswerOutcome = {
  kind: "answered",
  decisionId: "DEC-000012",
  answerFile: "DEC-000012.answer.yaml",
  answerVersion: 1,
  answerSha256: "a".repeat(64),
};

function setup(detail: DecisionDetail = detailOf(), outcome: DecisionAnswerOutcome = ANSWERED) {
  const { store, show } = storeWith([detail]);
  const answer = vi.fn(async () => outcome);
  const drafts = createDecisionDrafts({ answer });
  const view = () => (
    <DecisionView projectId="p1" decisionId={detail.id} decisions={store} answering={{ drafts }} />
  );
  const r = render(view());
  return { ...r, store, show, answer, drafts, view };
}

const ready = () => screen.findByRole("heading", { level: 2 });
const question = (name: string) => screen.getByRole("region", { name });
const FORMAT = "Which file format should exported reports use?";
const TARGETS = "Where may reports be exported to?";
const COMPRESS = "Compress exports larger than 1 MiB?";
const NAMING = "How should exported files be named?";
const review = () => screen.getByRole("button", { name: /^Review (answer|correction)…$/ });
const naming = () => within(question(NAMING)).getByRole("textbox");

/** Answers the fixture's required questions with the mouse. */
function fillByMouse() {
  fireEvent.click(within(question(FORMAT)).getByRole("radio", { name: "CSV" }));
  fireEvent.click(within(question(TARGETS)).getByRole("checkbox", { name: /Local disk/ }));
  fireEvent.change(naming(), { target: { value: "report-{date}" } });
}

afterEach(() => vi.restoreAllMocks());

describe("AnswerForm", () => {
  it("an option's text can be selected: a drag-selection in it does not choose it (T-INV-13, WB-37)", async () => {
    setup();
    await ready();
    const csv = within(question(FORMAT)).getByRole("radio", { name: "CSV" });
    expect(csv).toHaveAttribute("data-selectable-row");
    selectText(csv);
    mouseClick(csv);
    expect(csv).toHaveAttribute("aria-checked", "false");
    clearSelection();
    mouseClick(csv);
    expect(csv).toHaveAttribute("aria-checked", "true");
  });

  it("shows an input for every question type; nothing is pre-selected, the recommendation only marked", async () => {
    setup();
    await ready();
    const format = question(FORMAT);
    const radios = within(format).getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("aria-label"))).toEqual([
      "JSON, recommended by Claude",
      "CSV",
      "Other: write your own answer",
    ]);
    for (const r of radios) expect(r).toHaveAttribute("aria-checked", "false");
    expect(within(question(TARGETS)).getAllByRole("checkbox")).toHaveLength(3);
    expect(
      within(question(COMPRESS))
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Yes1", "No2"]);
    expect(naming()).toHaveAttribute("placeholder", "report-{date}.json");
    expect(within(question(NAMING)).getByText("0 / 200")).toBeInTheDocument();
    // Collapsed comments, one per question.
    expect(screen.getAllByRole("button", { name: "+ Add a comment" })).toHaveLength(4);
    expect(review()).toHaveAttribute("aria-disabled", "true");
    expect(review()).toBeEnabled();
    expect(screen.getByText("3 required questions to answer.")).toBeInTheDocument();
    expect(within(format).getByText("Required: choose an answer.")).toBeInTheDocument();
  });

  it("answers with the mouse, confirms, and saves once with the expected hashes; then shows Answered", async () => {
    const { answer } = setup();
    await ready();
    fillByMouse();
    // A comment, opened from its button.
    fireEvent.click(within(question(TARGETS)).getByRole("button", { name: "+ Add a comment" }));
    fireEvent.change(within(question(TARGETS)).getByRole("textbox"), {
      target: { value: "Disk only for now." },
    });
    expect(review()).toBeEnabled();
    expect(screen.getByText("Ready — review it before it is saved.")).toBeInTheDocument();
    fireEvent.click(review());
    // The confirmation: every answer, and that answers are kept (AC-M7-10). Nothing saved yet.
    const dialog = await screen.findByRole("alertdialog", { name: "Save your answer" });
    expect(within(dialog).getByText("CSV")).toBeInTheDocument();
    expect(within(dialog).getByText("Local disk")).toBeInTheDocument();
    expect(within(dialog).getByText("Comment: Disk only for now.")).toBeInTheDocument();
    expect(within(dialog).getByText("Not answered")).toBeInTheDocument();
    expect(within(dialog).getByText(/Answers are kept/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Save answer" })).toHaveFocus();
    expect(answer).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save answer" }));
    await screen.findByText("Answered");
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer).toHaveBeenCalledWith(
      "p1",
      "DEC-000012",
      {
        answers: [
          { question_id: "format", option_ids: ["csv"] },
          { question_id: "targets", option_ids: ["disk"], comment: "Disk only for now." },
          { question_id: "naming", text: "report-{date}" },
        ],
      },
      { decisionSha256: "sha-dec", activeVersion: null, activeSha256: null },
    );
    // Read-only now: no second submit (REQ-DEC-16).
    expect(screen.queryByRole("button", { name: /Review/ })).toBeNull();
    expect(naming()).toBeDisabled();
    expect(screen.getByText("DEC-000012.answer.yaml")).toBeInTheDocument();
    // The focus is not lost with the dialog: the decision keeps it, so Esc still leads back (F-M7-01).
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Decision DEC-000012" })).toHaveFocus(),
    );
  });

  it("validates: Other needs its text, a full multiple choice takes no more, text over max_length", async () => {
    setup();
    await ready();
    const format = question(FORMAT);
    fireEvent.click(within(format).getByRole("radio", { name: /Other/ }));
    expect(within(format).getByRole("radio", { name: /Other/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(
      within(format).getByText(/Write your own answer, or choose an option/),
    ).toBeInTheDocument();
    fireEvent.change(within(format).getByLabelText("Your own answer"), {
      target: { value: "YAML" },
    });
    expect(within(format).getByText("✓ Answered")).toBeInTheDocument();
    // max_select 2: the third option is not taken.
    const targets = question(TARGETS);
    fireEvent.click(within(targets).getByRole("checkbox", { name: /Local disk/ }));
    fireEvent.click(within(targets).getByRole("checkbox", { name: /Clipboard/ }));
    const email = within(targets).getByRole("checkbox", { name: /E-mail/ });
    expect(email).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(email);
    expect(email).toHaveAttribute("aria-checked", "false");
    // Text: the counter and the limit.
    fireEvent.change(naming(), { target: { value: "x".repeat(201) } });
    expect(within(question(NAMING)).getByText("201 / 200")).toBeInTheDocument();
    expect(within(question(NAMING)).getByRole("alert")).toHaveTextContent(
      "Too long: 201 of at most 200 characters.",
    );
    expect(review()).toHaveAttribute("aria-disabled", "true");
    expect(review()).toBeEnabled();
    expect(screen.getByText("1 answer to fix.")).toBeInTheDocument();
  });

  it("Ctrl+Enter with questions missing marks them and focuses the first; no confirmation", async () => {
    const { answer } = setup();
    await ready();
    fireEvent.keyDown(naming(), { key: "Enter", ctrlKey: true });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(within(question(FORMAT)).getByRole("alert")).toHaveTextContent(
      "Required: choose an answer.",
    );
    expect(within(question(FORMAT)).getAllByRole("radio")[0]).toHaveFocus();
    expect(answer).not.toHaveBeenCalled();
  });

  it("can be answered with the keyboard only: numbers, Space, Enter, Esc, Ctrl+Enter (AC-M7-09)", async () => {
    const { answer } = setup();
    await ready();
    // The view focuses the first unanswered question's options.
    const json = within(question(FORMAT)).getByRole("radio", { name: /JSON/ });
    await waitFor(() => expect(json).toHaveFocus());
    // Down to CSV, Up back, then "2" picks CSV and goes on to the next question.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(within(question(FORMAT)).getByRole("radio", { name: "CSV" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(json).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "2" });
    expect(within(question(FORMAT)).getByRole("radio", { name: "CSV" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const targets = question(TARGETS);
    expect(within(targets).getByRole("checkbox", { name: /Local disk/ })).toHaveFocus();
    // Space toggles a checkbox and stays; Down; Space; Enter goes on.
    fireEvent.keyDown(document.activeElement!, { key: " " });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: " " });
    expect(
      within(targets)
        .getAllByRole("checkbox")
        .map((c) => c.getAttribute("aria-checked")),
    ).toEqual(["true", "true", "false"]);
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    // Yes / No: Enter on the focused option selects it and goes on.
    expect(within(question(COMPRESS)).getByRole("radio", { name: "Yes" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(within(question(COMPRESS)).getByRole("radio", { name: "No" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(naming()).toHaveFocus();
    fireEvent.change(naming(), { target: { value: "r-{date}" } });
    // Enter in the last question: the confirmation, "Save answer" focused.
    fireEvent.keyDown(naming(), { key: "Enter" });
    let dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Save answer" })).toHaveFocus();
    // Esc cancels the confirmation (and does not leave the decision), back to Review.
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(review()).toHaveFocus());
    expect(answer).not.toHaveBeenCalled();
    // Ctrl+Enter from anywhere in the form opens it again; Enter on the focused button saves (the browser clicks it).
    fireEvent.keyDown(review(), { key: "Enter", ctrlKey: true });
    dialog = await screen.findByRole("alertdialog");
    fireEvent.click(document.activeElement!);
    await screen.findByText("Answered");
    expect(answer).toHaveBeenCalledWith(
      "p1",
      "DEC-000012",
      {
        answers: [
          { question_id: "format", option_ids: ["csv"] },
          { question_id: "targets", option_ids: ["disk", "clipboard"] },
          { question_id: "compress", option_ids: ["no"] },
          { question_id: "naming", text: "r-{date}" },
        ],
      },
      expect.anything(),
    );
  });

  it("Esc leaves an Other or comment field first, without going back to the widget", async () => {
    setup();
    await ready();
    const back = vi.fn(() => true);
    const unregister = registerRowFocus("p1", back);
    const format = question(FORMAT);
    fireEvent.keyDown(within(format).getByRole("radio", { name: /JSON/ }), { key: "3" });
    const other = within(format).getByLabelText("Your own answer");
    await waitFor(() => expect(other).toHaveFocus());
    fireEvent.keyDown(other, { key: "Escape" });
    // Empty: Other unselected, focus back on its row.
    await waitFor(() => expect(within(format).getByRole("radio", { name: /Other/ })).toHaveFocus());
    expect(within(format).getByRole("radio", { name: /Other/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(within(format).getByRole("button", { name: "+ Add a comment" }));
    const comment = within(format).getByRole("textbox");
    await waitFor(() => expect(comment).toHaveFocus());
    fireEvent.keyDown(comment, { key: "Escape" });
    await waitFor(() =>
      expect(within(format).getByRole("button", { name: "+ Add a comment" })).toHaveFocus(),
    );
    expect(back).not.toHaveBeenCalled();
    // Then Esc goes back to the widget.
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(back).toHaveBeenCalledWith("DEC-000012");
    unregister();
  });

  it.each<[DecisionAnswerOutcome, string, boolean]>([
    [
      { kind: "changed", message: "the decision changed" },
      "The decision changed outside Kodare",
      true,
    ],
    [
      { kind: "answeredMeanwhile", message: "answered already", activeVersion: 1 },
      "This decision was answered meanwhile",
      true,
    ],
    [
      { kind: "correctedMeanwhile", message: "version 3", activeVersion: 3 },
      "The answer was corrected meanwhile",
      true,
    ],
    [
      { kind: "gate", message: "another project's AI workspace" },
      "Kodare may not write in this AI workspace now",
      false,
    ],
    [
      { kind: "notAnswerable", message: "withdrawn", status: "withdrawn" },
      "This decision cannot be answered",
      false,
    ],
    [{ kind: "notEligible", reason: "off", message: "no" }, "The answer was not saved", false],
    [{ kind: "io", message: "disk full" }, "The answer could not be saved", false],
  ])(
    "a %o outcome says why in a warning card and keeps the input",
    async (outcome, title, reload) => {
      const { answer, show } = setup(detailOf(), outcome);
      await ready();
      fillByMouse();
      fireEvent.click(review());
      fireEvent.click(await screen.findByRole("button", { name: "Save answer" }));
      const card = await screen.findByRole("alertdialog", { name: title });
      expect(card).toHaveClass("dialog-card--warning");
      expect(
        within(card).getByText("message" in outcome ? outcome.message : ""),
      ).toBeInTheDocument();
      expect(answer).toHaveBeenCalledTimes(1);
      if (reload) {
        const calls = show.mock.calls.length;
        fireEvent.click(within(card).getByRole("button", { name: "Reload" }));
        await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
        expect(show.mock.calls.length).toBeGreaterThan(calls);
      } else {
        fireEvent.click(within(card).getByRole("button", { name: "OK" }));
        expect(screen.queryByRole("alertdialog")).toBeNull();
      }
      // The input is kept.
      expect(within(question(FORMAT)).getByRole("radio", { name: "CSV" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      expect(naming()).toHaveValue("report-{date}");
    },
  );

  it("a failed call is shown like an io outcome", async () => {
    const { answer } = setup();
    answer.mockRejectedValueOnce(new Error("channel closed"));
    await ready();
    fillByMouse();
    fireEvent.click(review());
    fireEvent.click(await screen.findByRole("button", { name: "Save answer" }));
    const card = await screen.findByRole("alertdialog", { name: "The answer could not be saved" });
    expect(within(card).getByText("channel closed")).toBeInTheDocument();
  });

  it("an invalid outcome lists the backend's problems next to the questions", async () => {
    setup(detailOf(), {
      kind: "invalid",
      problems: [
        {
          code: "x",
          path: "answers[2].text",
          message: "text is not allowed here",
          line: null,
          column: null,
        },
        { code: "y", path: "", message: "something else", line: null, column: null },
      ],
    });
    await ready();
    fillByMouse();
    fireEvent.click(review());
    fireEvent.click(await screen.findByRole("button", { name: "Save answer" }));
    expect(
      await within(question(NAMING)).findByText("text is not allowed here"),
    ).toBeInTheDocument();
    expect(screen.getByText(/Nothing was saved: the answer breaks/)).toBeInTheDocument();
    expect(screen.getByText("something else")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("an archived decision is read-only: no correction, the archive and Claude's used mark said (T-INV-50)", async () => {
    const detail = detailOf({
      status: "answered",
      activeVersion: 1,
      answers: [version(1, "active")],
      unansweredRequired: 0,
      archived: true,
      used: {
        file: "DEC-000012.used.yaml",
        sha256: "sha-used",
        current: true,
        answerVersion: 1,
        problems: [],
        reasons: [],
        used: {
          schema_version: 1,
          decision_id: "DEC-000012",
          decision_sha256: "sha-dec",
          answer_sha256: "sha-1",
          used_at: "2026-11-30T10:00:00Z",
        },
      },
    });
    setup(detail);
    await ready();
    expect(screen.getByText("Archived — read-only")).toBeInTheDocument();
    expect(screen.getByText(/Claude Code marked this answer used on/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Correct answer…" })).toBeNull();
  });

  it("corrects an answer: pre-filled, an optional reason, a warning confirmation, version N+1 (D-163)", async () => {
    const detail = detailOf({
      status: "answered",
      activeVersion: 1,
      answers: [version(1, "active")],
      unansweredRequired: 0,
    });
    const { answer } = setup(detail, {
      ...ANSWERED,
      answerVersion: 2,
      answerFile: "DEC-000012.answer.2.yaml",
    });
    await ready();
    // Read-only until "Correct answer…".
    expect(screen.queryByRole("button", { name: /Review/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Correct answer…" }));
    expect(screen.getByText("Correcting your answer — version 2")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Correct answer…" })).toBeNull();
    // Pre-filled with the active answer.
    expect(within(question(FORMAT)).getByRole("radio", { name: "CSV" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(question(TARGETS)).getByLabelText("Comment (optional)")).toHaveValue(
      "Clipboard only for small reports.",
    );
    expect(naming()).toHaveValue("report-{title}-{date}");
    fireEvent.click(within(question(FORMAT)).getByRole("radio", { name: /JSON/ }));
    fireEvent.change(screen.getByLabelText("Reason for the correction (optional)"), {
      target: { value: "CSV cannot hold nested totals." },
    });
    fireEvent.click(review());
    const dialog = await screen.findByRole("alertdialog", { name: "Save the corrected answer" });
    expect(dialog).toHaveClass("dialog-card--warning");
    expect(
      within(dialog).getByText(/may already have acted on the earlier answer/),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/stays in History/)).toBeInTheDocument();
    expect(
      within(dialog).getByText("This becomes version 2.", { exact: false }),
    ).toBeInTheDocument();
    // The safe answer is focused for a correction.
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save answer" }));
    await screen.findByText("Answer corrected — version 2");
    expect(answer).toHaveBeenCalledWith(
      "p1",
      "DEC-000012",
      expect.objectContaining({
        answers: expect.arrayContaining([{ question_id: "format", option_ids: ["json"] }]),
        note: "CSV cannot hold nested totals.",
      }),
      { decisionSha256: "sha-dec", activeVersion: 1, activeSha256: "sha-v1" },
    );
  });

  it("a cancelled correction goes back to the read-only answer", async () => {
    setup(detailOf({ status: "answered", activeVersion: 1, answers: [version(1, "active")] }));
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Correct answer…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel correction" }));
    expect(screen.queryByRole("button", { name: /Review/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Correct answer…" })).toBeInTheDocument();
  });

  it("keeps the draft when the tab is switched away and back", async () => {
    const r = setup();
    await ready();
    fireEvent.click(within(question(FORMAT)).getByRole("radio", { name: "CSV" }));
    fireEvent.change(naming(), { target: { value: "kept" } });
    r.unmount();
    render(r.view());
    await ready();
    expect(within(question(FORMAT)).getByRole("radio", { name: "CSV" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(naming()).toHaveValue("kept");
  });

  it("pre-selects Claude's open proposal and sends its hash with the answer", async () => {
    const detail = detailOf({
      proposal: {
        file: "DEC-000012.proposed.yaml",
        sha256: "p".repeat(64),
        state: "open",
        problems: [],
        reasons: [],
        proposal: {
          schema_version: 1,
          decision_id: "DEC-000012",
          decision_sha256: "sha-dec",
          proposed_at: "2026-11-28T15:00:00Z",
          answers: [
            { question_id: "format", option_ids: ["json"] },
            { question_id: "targets", option_ids: ["disk"] },
            { question_id: "naming", text: "auto-{date}" },
          ],
          rationale: "JSON round-trips.",
        },
      },
    });
    const { answer } = setup(detail);
    await ready();
    expect(screen.getByText("Claude Code proposes an answer")).toBeInTheDocument();
    expect(within(question(FORMAT)).getByRole("radio", { name: /JSON/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(naming()).toHaveValue("auto-{date}");
    fireEvent.click(review());
    fireEvent.click(await screen.findByRole("button", { name: "Save answer" }));
    await screen.findByText("Answered");
    expect(answer).toHaveBeenCalledWith(
      "p1",
      "DEC-000012",
      expect.objectContaining({ proposalSha256: "p".repeat(64) }),
      expect.anything(),
    );
  });

  it("gives every focusable element of the form a visible focus ring", async () => {
    setup();
    await ready();
    fireEvent.click(within(question(FORMAT)).getByRole("radio", { name: /Other/ }));
    fireEvent.click(within(question(TARGETS)).getByRole("button", { name: "+ Add a comment" }));
    // The one ring of base.css (T-INV-46, D-270), and no rule of the style sheets that sets another outline on one of
    // the form's controls.
    expect(hasGlobalRing(await readText("src/styles/base.css"))).toBe(true);
    const own = (await Promise.all(STYLE_SHEETS.map(readText))).flatMap(outlineRules);
    const form = document.querySelector(".decision-form")!;
    const focusable = form.querySelectorAll<HTMLElement>(
      "button:not([disabled]), input, textarea, [tabindex]",
    );
    expect(focusable.length).toBeGreaterThan(8);
    for (const el of focusable) {
      const other = own.find((r) => {
        try {
          return el.matches(atRest(r.selector));
        } catch {
          return false;
        }
      });
      expect(other, `${el.outerHTML.slice(0, 80)}: ${other?.selector} sets another outline`).toBe(
        undefined,
      );
    }
  });

  it("the view's Esc handler is not reached while a confirmation is open", async () => {
    setup();
    await ready();
    const back = vi.fn(() => true);
    const unregister = registerRowFocus("p1", back);
    fillByMouse();
    fireEvent.click(review());
    await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    });
    expect(back).not.toHaveBeenCalled();
    unregister();
  });
});

describe("AnswerForm — T-INV-48", () => {
  it("Use this takes Claude's recommendation only on the click (WB-43, REQ-DEC-05); Review still follows", async () => {
    const { answer } = setup();
    await ready();
    const format = question(FORMAT);
    const json = within(format).getByRole("radio", { name: /JSON/ });
    // Nothing is chosen before the click.
    expect(json).toHaveAttribute("aria-checked", "false");
    fireEvent.click(
      within(format).getByRole("button", { name: "Use Claude's recommendation for Format" }),
    );
    expect(json).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(json).toHaveFocus());
    expect(
      within(format).queryByRole("button", { name: /Use Claude's recommendation/ }),
    ).toBeNull();
    expect(within(format).getByText("✓ Your choice is the recommendation.")).toBeInTheDocument();
    // A question without a recommendation has no button.
    expect(within(question(NAMING)).queryByRole("button", { name: /recommendation/ })).toBeNull();
    // Choosing another option offers it again.
    fireEvent.click(within(format).getByRole("radio", { name: "CSV" }));
    expect(
      within(format).getByRole("button", { name: /Use Claude's recommendation/ }),
    ).toBeTruthy();
    expect(answer).not.toHaveBeenCalled();
  });

  it("Use Claude's recommendations fills only the unanswered questions, then goes to what is left", async () => {
    const { answer, drafts } = setup();
    await ready();
    // Nothing is in the form before the click.
    expect(drafts.getState().drafts).toEqual({});
    fireEvent.click(within(question(TARGETS)).getByRole("checkbox", { name: /Clipboard/ }));
    const all = screen.getByRole("button", {
      name: "Use Claude's recommendation for the unanswered question",
    });
    fireEvent.click(all);
    expect(within(question(FORMAT)).getByRole("radio", { name: /JSON/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // Targets had a choice: it stays as the user made it.
    expect(within(question(TARGETS)).getByRole("checkbox", { name: /Clipboard/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(question(TARGETS)).getByRole("checkbox", { name: /Local disk/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    // On to the question still missing.
    await waitFor(() => expect(naming()).toHaveFocus());
    expect(screen.queryByRole("button", { name: /unanswered/ })).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(answer).not.toHaveBeenCalled();
  });

  it("Use Claude's recommendations for several, and Review then confirms before anything is saved", async () => {
    const { answer } = setup();
    await ready();
    fireEvent.change(naming(), { target: { value: "r-{date}" } });
    fireEvent.click(
      screen.getByRole("button", {
        name: "Use Claude's recommendations for the 2 unanswered questions",
      }),
    );
    await waitFor(() => expect(review()).toHaveFocus());
    expect(review()).not.toHaveAttribute("aria-disabled");
    fireEvent.click(review());
    const dialog = await screen.findByRole("alertdialog", { name: "Save your answer" });
    expect(within(dialog).getByText("JSON")).toBeInTheDocument();
    expect(within(dialog).getByText("Local disk")).toBeInTheDocument();
    expect(answer).not.toHaveBeenCalled();
  });

  it("Review stays operable with questions missing: a click finds them, the status names them (WB-42)", async () => {
    const { answer } = setup();
    await ready();
    fireEvent.click(within(question(FORMAT)).getByRole("radio", { name: "CSV" }));
    const missing = document.querySelector<HTMLElement>(".decision-form__missing")!;
    expect(
      within(missing)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Targets", "File name"]);
    fireEvent.click(review());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(within(question(TARGETS)).getAllByRole("checkbox")[0]).toHaveFocus();
    expect(within(question(TARGETS)).getByRole("alert")).toHaveTextContent("Required");
    fireEvent.click(within(missing).getByRole("button", { name: "File name" }));
    expect(naming()).toHaveFocus();
    expect(answer).not.toHaveBeenCalled();
  });

  it("the key hint unfolds from ? (narrow forms, WB-45)", async () => {
    setup();
    await ready();
    const toggle = screen.getByRole("button", { name: "Keyboard keys" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(document.querySelector(".decision-form__keys--shown")).not.toBeNull();
    const css = await readText("src/styles/shell.css");
    expect(css).toMatch(/@container \(max-width: 560px\)[\s\S]*?\.decision-form__keys-toggle/);
  });

  it("a narrow card shows the preview right under the current option (WB-45)", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () =>
        ({
          width: 400,
          height: 300,
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 400,
          bottom: 300,
          toJSON: () => ({}),
        }) as DOMRect,
    );
    setup();
    await ready();
    const group = within(question(FORMAT)).getByRole("radiogroup");
    const preview = group.querySelector(".decision-q__preview--inline");
    expect(preview).not.toBeNull();
    // Right after the JSON row (the current one).
    expect(preview!.previousElementSibling).toBe(
      within(group).getByRole("radio", { name: /JSON/ }),
    );
    fireEvent.focus(within(group).getByRole("radio", { name: "CSV" }));
    expect(group.querySelector(".decision-q__preview--inline")!.previousElementSibling).toBe(
      within(group).getByRole("radio", { name: "CSV" }),
    );
  });

  it("after a save the focus goes to Next waiting decision, which opens the next one (WB-25)", async () => {
    const other = detailOf({
      id: "DEC-000014",
      title: "Name of the export menu entry",
      priority: "normal",
      blockedTasks: [],
    });
    const { store } = storeWith([detailOf(), other]);
    const drafts = createDecisionDrafts({ answer: vi.fn(async () => ANSWERED) });
    const openDecision = vi.fn();
    render(
      <DecisionView
        projectId="p1"
        decisionId="DEC-000012"
        decisions={store}
        answering={{ drafts }}
        links={{ openDecision }}
      />,
    );
    await ready();
    // While it waits, no "next".
    expect(screen.queryByRole("button", { name: /Next waiting decision/ })).toBeNull();
    fillByMouse();
    fireEvent.click(review());
    const dialog = await screen.findByRole("alertdialog", { name: "Save your answer" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save answer" }));
    const next = await screen.findByRole("button", { name: "Next waiting decision (1 left)" });
    await waitFor(() => expect(next).toHaveFocus());
    fireEvent.click(next);
    expect(openDecision).toHaveBeenCalledWith("DEC-000014");
  });

  it("after the last one is saved it says nothing else waits", async () => {
    const drafts = createDecisionDrafts({ answer: vi.fn(async () => ANSWERED) });
    const { store } = storeWith([detailOf()]);
    render(
      <DecisionView
        projectId="p1"
        decisionId="DEC-000012"
        decisions={store}
        answering={{ drafts }}
        links={{ openDecision: vi.fn() }}
      />,
    );
    await ready();
    fillByMouse();
    fireEvent.click(review());
    const dialog = await screen.findByRole("alertdialog", { name: "Save your answer" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save answer" }));
    expect(await screen.findByText("Nothing else is waiting for you.")).toBeInTheDocument();
  });
});
