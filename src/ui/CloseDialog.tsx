// The close questions (T-M4-06, AC-M4-09..11): unsaved documents (Save all / Discard / Cancel), running jobs
// (Close anyway / Cancel) and, once the close is confirmed, Claude's status being saved (Close now / Cancel, T-M4-15)
// — or, when that save timed out or could not be asked, why (T-SAFE-01, AC-M4-27). The flow and its answers are in
// src/state/closeFlow.ts.
import { useId, useRef } from "react";
import { useStore } from "zustand";
import type {
  CloseAnswer,
  CloseFlowStoreApi,
  JobItem,
  SavingItem,
  UnsavedItem,
} from "../state/closeFlow";
import { SAVE_MAX_MS } from "../terminal/claudeWorklog";
import { DialogButton, DialogCard } from "./common/DialogCard";

const TERMINAL_NAMES = {
  claude: "Claude Code terminal",
  personal: "Personal terminal",
  // TASK-000117: the shell at the bottom of the Documents window.
  documents: "Documents window terminal",
} as const;

/** What runs in a listed terminal; an idle Claude Code is listed for its unsent prompt text (PR-B-13). */
const jobText = (item: JobItem): string =>
  item.unsent
    ? "Claude Code, unsent text in the prompt"
    : item.claude
      ? "Claude Code"
      : "a running program";

/** What happened to one project's status save. */
function outcomeText(item: SavingItem): string {
  switch (item.outcome) {
    case "saved":
      return "saved";
    case "timeout":
      return `not saved: Claude Code did not finish within ${SAVE_MAX_MS / 60_000} minutes`;
    default:
      return `not asked: ${item.reason ?? "Claude Code could not be asked"}`;
  }
}

export function CloseDialog({ flow }: { flow: CloseFlowStoreApi }) {
  const question = useStore(flow, (s) => s.question);
  const busy = useStore(flow, (s) => s.busy);
  const answer = useStore(flow, (s) => s.answer);
  const titleId = useId();
  // Where the focus was before the questions: it goes back there when they are cancelled (F-T-M4-06-09).
  const before = useRef<HTMLElement | null>(null);
  // Taken while rendering the opening question: the dialog's autofocus moves the focus before any effect runs.
  if (question !== null && before.current === null && document.activeElement instanceof HTMLElement)
    before.current = document.activeElement;
  else if (question === null && !busy) before.current = null;
  const reply = (a: CloseAnswer) => {
    answer(a);
    if (a === "cancel") {
      const back = before.current;
      before.current = null;
      setTimeout(() => {
        if (back?.isConnected) back.focus();
      }, 0);
    }
  };
  if (!question) return null;
  const cancel = () => reply("cancel");
  const projects = new Set(question.items.map((i) => i.projectId));
  // The project is named when the window closes, or always in the title when one project closes.
  const named = question.window && projects.size > 1;
  const project = question.items[0]?.project ?? "";
  if (question.kind === "saving" && question.items.some((i) => i.outcome !== undefined)) {
    return (
      <DialogCard
        modal
        tone="warning"
        titleId={titleId}
        title="Claude's status was not saved"
        onEscape={cancel}
        actions={
          <>
            <DialogButton kind="danger" onClick={() => reply("close")}>
              Close now
            </DialogButton>
            {/* The safe answer has the focus: Enter closes nothing. */}
            <DialogButton autoFocus onClick={cancel}>
              Cancel
            </DialogButton>
          </>
        }
      >
        <ul className="dialog__list" aria-label="Claude's status">
          {question.items.map((item) => (
            <li key={item.projectId}>
              {item.project}: {outcomeText(item)}
            </li>
          ))}
        </ul>
        <p>
          Nothing more is typed into Claude Code. Cancel keeps it running; closing ends it without
          that save.
        </p>
      </DialogCard>
    );
  }
  if (question.kind === "saving") {
    return (
      <DialogCard
        modal
        tone="info"
        titleId={titleId}
        title="Saving Claude's status…"
        onEscape={cancel}
        actions={
          <>
            <DialogButton kind="danger" onClick={() => reply("close")}>
              Close now
            </DialogButton>
            {/* The safe answer has the focus: Enter closes nothing. */}
            <DialogButton autoFocus onClick={cancel}>
              Cancel
            </DialogButton>
          </>
        }
      >
        <p role="status">
          Claude Code is bringing its worklog up to date before{" "}
          {question.window ? "Kodare closes" : `${project} closes`}.
        </p>
        {named && (
          <ul className="dialog__list" aria-label="Projects">
            {question.items.map((item) => (
              <li key={item.projectId}>{item.project}</li>
            ))}
          </ul>
        )}
      </DialogCard>
    );
  }
  if (question.kind === "unsaved") {
    return (
      <DialogCard
        modal
        tone="warning"
        titleId={titleId}
        title={
          question.window
            ? "Save changes before closing?"
            : `Save changes before closing ${project}?`
        }
        onEscape={() => !busy && cancel()}
        actions={
          <>
            <DialogButton kind="accent" autoFocus disabled={busy} onClick={() => reply("save")}>
              Save all
            </DialogButton>
            <DialogButton disabled={busy} onClick={() => reply("discard")}>
              Discard
            </DialogButton>
            <DialogButton disabled={busy} onClick={cancel}>
              Cancel
            </DialogButton>
          </>
        }
      >
        <p>Not saved yet:</p>
        <ul className="dialog__list" aria-label="Unsaved documents">
          {question.items.map((item: UnsavedItem) => (
            <li key={`${item.projectId}\0${item.id}`}>
              {item.title}
              {named && <span className="dialog__note"> — {item.project}</span>}
            </li>
          ))}
        </ul>
        {question.items.some((i) => /^(decision|inbox)-answer:/.test(i.id)) && (
          <p className="dialog__note">
            A decision&apos;s answer is saved only after its own confirmation: Save all shows it
            instead of closing.
          </p>
        )}
        {busy && (
          <p className="dialog__note" role="status">
            Working…
          </p>
        )}
      </DialogCard>
    );
  }
  // What closes: Kodare, a project, or what the question names (the Documents window, TASK-000117).
  const subject = question.subject ?? (question.window ? "Kodare" : project);
  const title = `Close ${subject} and end running jobs?`;
  return (
    <DialogCard
      modal
      tone="danger"
      titleId={titleId}
      title={
        question.unknown !== undefined
          ? `Close ${question.subject ?? (question.window ? "Kodare" : "the project")} without checking for running jobs?`
          : title
      }
      onEscape={cancel}
      actions={
        <>
          <DialogButton kind="danger" onClick={() => reply("close")}>
            Close anyway
          </DialogButton>
          {/* The safe answer has the focus: Enter ends nothing. */}
          <DialogButton autoFocus onClick={cancel}>
            Cancel
          </DialogButton>
        </>
      }
    >
      {question.unknown !== undefined ? (
        <p>
          Could not check the terminals for running jobs: {question.unknown}. Closing ends whatever
          runs in them.
        </p>
      ) : (
        <>
          <p>Closing ends what runs in:</p>
          <ul className="dialog__list" aria-label="Running jobs">
            {question.items.map((item: JobItem) => (
              <li key={`${item.projectId}\0${item.role}`}>
                {named && `${item.project}: `}
                {TERMINAL_NAMES[item.role]} ({jobText(item)})
              </li>
            ))}
          </ul>
        </>
      )}
    </DialogCard>
  );
}
