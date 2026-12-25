import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { DecisionAnswerOutcome, DecisionDetail } from "../../ipc/types";
import { detailOf, storeWith, version } from "../../test/decisionFixtures";
import { DecisionView } from "./DecisionView";
import { createDecisionDrafts } from "./drafts";

const ANSWERED: DecisionAnswerOutcome = {
  kind: "answered",
  decisionId: "DEC-000012",
  answerFile: "DEC-000012.answer.yaml",
  answerVersion: 1,
};

function setup(detail: DecisionDetail = detailOf(), outcome: DecisionAnswerOutcome = ANSWERED) {
  const { store } = storeWith([detail]);
  const answer = vi.fn(async () => outcome);
  const drafts = createDecisionDrafts({ answer });
  const view = () => (
    <DecisionView projectId="p1" decisionId={detail.id} decisions={store} answering={{ drafts }} />
  );
  return { ...render(view()), answer, drafts, view };
}

const ready = () => screen.findByRole("heading", { level: 2 });
const question = (name: string) => within(screen.getByRole("region", { name }));
const format = () => question("Which file format should exported reports use?");
const targets = () => question("Where may reports be exported to?");
const naming = () => question("How should exported files be named?").getByRole("textbox");
const csv = () => format().getByRole("radio", { name: "CSV" });
const review = () => screen.getByRole("button", { name: /^Review (answer|correction)…$/ });
const save = async () => {
  fireEvent.click(review());
  fireEvent.click(await screen.findByRole("button", { name: "Save answer" }));
};

function fill() {
  fireEvent.click(csv());
  fireEvent.click(targets().getByRole("checkbox", { name: /Local disk/ }));
  fireEvent.change(naming(), { target: { value: "report-{date}" } });
}

it("shows what will be sent, and saves it once, as given, on the confirmation only", async () => {
  const { answer } = setup();
  await ready();
  fill();
  fireEvent.click(targets().getByRole("button", { name: "+ Add a comment" }));
  fireEvent.change(targets().getByRole("textbox"), { target: { value: "Disk only for now." } });
  fireEvent.click(review());
  const dialog = await screen.findByRole("alertdialog", { name: "Save your answer" });
  for (const said of ["CSV", "Local disk", "Comment: Disk only for now.", "Not answered"])
    expect(within(dialog).getByText(said)).toBeInTheDocument();
  expect(answer).not.toHaveBeenCalled();
  const button = within(dialog).getByRole("button", { name: "Save answer" });
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText("Answered");
  expect(answer).toHaveBeenCalledExactlyOnceWith(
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
  expect(screen.queryByRole("button", { name: /Review/ })).toBeNull();
  expect(naming()).toBeDisabled();
});

it.each<[DecisionAnswerOutcome | Error, string, string]>([
  [{ kind: "changed", message: "changed" }, "The decision changed outside Kodare", "Refresh"],
  [{ kind: "io", message: "disk full" }, "The answer could not be saved", "OK"],
  [new Error("channel closed"), "The answer could not be saved", "OK"],
])(
  "an answer that was not saved (%o) is said and stays in the form",
  async (outcome, title, ok) => {
    const { answer } = setup(detailOf(), outcome instanceof Error ? ANSWERED : outcome);
    if (outcome instanceof Error) answer.mockRejectedValueOnce(outcome);
    await ready();
    fill();
    await save();
    const card = await screen.findByRole("alertdialog", { name: title });
    fireEvent.click(within(card).getByRole("button", { name: ok }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(answer).toHaveBeenCalledTimes(1);
    expect(csv()).toBeChecked();
    expect(naming()).toHaveValue("report-{date}");
  },
);

it("a correction starts from the answer in force and is saved against it", async () => {
  const detail = detailOf({
    status: "answered",
    activeVersion: 1,
    answers: [version(1, "active")],
    unansweredRequired: 0,
  });
  const { answer } = setup(detail, { ...ANSWERED, answerVersion: 2 });
  await ready();
  fireEvent.click(screen.getByRole("button", { name: "Correct answer…" }));
  expect(csv()).toBeChecked();
  expect(naming()).toHaveValue("report-{title}-{date}");
  fireEvent.click(format().getByRole("radio", { name: /JSON/ }));
  fireEvent.change(screen.getByLabelText("Reason (optional)"), {
    target: { value: "CSV cannot hold nested totals." },
  });
  await save();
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

it("keeps the draft when the tab is switched away and back", async () => {
  const r = setup();
  await ready();
  fireEvent.click(csv());
  fireEvent.change(naming(), { target: { value: "kept" } });
  r.unmount();
  render(r.view());
  await ready();
  expect(csv()).toBeChecked();
  expect(naming()).toHaveValue("kept");
});

it("with a required question missing nothing is confirmed; the question says so", async () => {
  setup();
  await ready();
  fireEvent.click(csv());
  fireEvent.click(review());
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(targets().getByRole("alert")).toHaveTextContent("Choose an answer");
});

it("an answer is saved against the decision it was written for; a newer one is taken only on a press", async () => {
  const { answer, drafts } = setup();
  const before = { ...detailOf(), sha256: "sha-before" };
  drafts.getState().discard("p1", before.id);
  drafts.getState().start("p1", before, "answer");
  await ready();
  fill();
  expect(screen.getByText("Changed while you were answering")).toBeInTheDocument();
  answer.mockResolvedValueOnce({ kind: "changed", message: "changed" });
  await save();
  const against = (decisionSha256: string) =>
    expect(answer).toHaveBeenLastCalledWith(
      "p1",
      "DEC-000012",
      expect.anything(),
      expect.objectContaining({ decisionSha256 }),
    );
  against("sha-before");
  fireEvent.click(await screen.findByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(naming()).toHaveValue("report-{date}");
  await save();
  against("sha-dec");
});
