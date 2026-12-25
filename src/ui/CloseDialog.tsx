import { useId, useRef, useState } from "react";
import { useStore } from "zustand";
import type {
  CloseAnswer,
  CloseFlowStoreApi,
  JobItem,
  SavingItem,
  UnsavedItem,
} from "../state/closeFlow";
import { agentOf, commonName } from "../state/agents";
import { Button } from "./common/Button";
import { ConfirmCard, DialogCard } from "./common/DialogCard";
import { SaveQuestion } from "./common/SaveQuestion";
import { afterLogout, ENDS_WITH_LOGOUT } from "./settings/OnCloseSection";

const terminalName = ({ projectId, role }: JobItem): string =>
  `${role === "claude" ? agentOf(projectId).name : "Personal"} terminal`;

/** An idle agent is listed for its unsent prompt text. */
const jobText = (item: JobItem): string =>
  item.unsent
    ? `${agentOf(item.projectId).name}, ${item.unsent === "maybe" ? "maybe " : ""}unsent text in the prompt`
    : item.claude
      ? agentOf(item.projectId).name
      : "a running program";

function outcomeText(item: SavingItem): string {
  switch (item.outcome) {
    case "saved":
      return "saved";
    case "notWritten":
      return "asked, but the worklog was not written";
    default:
      return `not asked: ${item.reason ?? `${agentOf(item.projectId).name} could not be asked`}`;
  }
}

function Jobs({ items, named }: { items: readonly JobItem[]; named: boolean }) {
  return (
    <ul className="dialog__list" aria-label="Running jobs">
      {items.map((item) => (
        <li key={`${item.projectId}\0${item.role}`}>
          {named && `${item.project}: `}
          {terminalName(item)} ({jobText(item)})
        </li>
      ))}
    </ul>
  );
}

function GoOnQuestion({
  titleId,
  items,
  projects,
  remember: canRemember,
  onAnswer,
}: {
  titleId: string;
  items: readonly JobItem[];
  projects: readonly string[];
  remember: boolean;
  onAnswer(answer: CloseAnswer, remember?: boolean): void;
}) {
  const [ticked, setTicked] = useState(false);
  const remember = canRemember && ticked;
  const cancel = () => onAnswer("cancel");
  const agents = items.flatMap((i) => (i.claude ? [i.projectId] : []));
  const claude = agents.length > 0;
  const saves = agents.some((id) => agentOf(id).abilities.told);
  const name = commonName(agents, "Each agent");
  return (
    <DialogCard
      modal
      titleId={titleId}
      title="Keep the terminals running when Kodare closes?"
      onEscape={cancel}
      actions={
        <>
          <Button kind="primary" onClick={() => onAnswer("keep", remember)}>
            Keep running
          </Button>
          <Button onClick={() => onAnswer("end", remember)}>
            {saves ? "Save and end" : "End them"}
          </Button>
          <Button autoFocus onClick={cancel}>
            Cancel
          </Button>
        </>
      }
    >
      <Jobs items={items} named={projects.length > 1} />
      <p>
        {claude
          ? `${name} goes on working and uses your quota${agents.some((id) => agentOf(id).abilities.usage) ? ", within your usage rules" : ""}. The icon beside the clock shows it and ends it.`
          : "The programs run on without a window. The icon beside the clock shows them and ends them."}
      </p>
      <p className="dialog__note">
        {claude ? `${ENDS_WITH_LOGOUT} ${afterLogout(name)}` : ENDS_WITH_LOGOUT}
      </p>
      {canRemember && (
        <label className="dialog__choice">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          {projects.length > 1 ? "Remember for these projects" : "Remember for this project"}
        </label>
      )}
    </DialogCard>
  );
}

export function CloseDialog({ flow }: { flow: CloseFlowStoreApi }) {
  const question = useStore(flow, (s) => s.question);
  const busy = useStore(flow, (s) => s.busy);
  const answer = useStore(flow, (s) => s.answer);
  const titleId = useId();
  const before = useRef<HTMLElement | null>(null);
  // Taken while rendering: the dialog's autofocus moves the focus before any effect runs.
  if (question !== null && before.current === null && document.activeElement instanceof HTMLElement)
    before.current = document.activeElement;
  else if (question === null && !busy) before.current = null;
  const reply = (a: CloseAnswer, remember?: boolean) => {
    if (remember) answer(a, true);
    else answer(a);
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
  const named = question.window && projects.size > 1;
  const project = question.items[0]?.project ?? "";
  if (
    question.kind === "saving" &&
    question.items.some((i) => i.outcome !== undefined && i.outcome !== "saved")
  ) {
    return (
      <ConfirmCard
        modal
        tone="warning"
        titleId={titleId}
        title="The worklog was not saved"
        confirm="Close now"
        onConfirm={() => reply("close")}
        onCancel={cancel}
      >
        <ul className="dialog__list" aria-label="Worklogs">
          {question.items.map((item) => (
            <li key={item.projectId}>
              {item.project}: {outcomeText(item)}
            </li>
          ))}
        </ul>
        <p>
          Closing now ends {commonName(question.items.map((i) => i.projectId))} without saving it.
        </p>
      </ConfirmCard>
    );
  }
  if (question.kind === "saving") {
    return (
      <ConfirmCard
        modal
        tone="info"
        titleId={titleId}
        title="Saving the worklog…"
        confirm="Close now"
        onConfirm={() => reply("close")}
        onCancel={cancel}
      >
        <p role="status">{question.window ? "Kodare" : project} closes when it is done.</p>
        {named && (
          <ul className="dialog__list" aria-label="Projects">
            {question.items.map((item) => (
              <li key={item.projectId}>
                {item.project}: {item.outcome ?? "saving…"}
              </li>
            ))}
          </ul>
        )}
      </ConfirmCard>
    );
  }
  if (question.kind === "unanswered") {
    return (
      <ConfirmCard
        modal
        tone="danger"
        titleId={titleId}
        title={`Close ${question.window ? "Kodare" : project} without the Documents window's changes?`}
        confirm="Close anyway"
        onConfirm={() => reply("close")}
        onCancel={cancel}
      >
        <p>The Documents window did not hand over its unsaved changes. They may be lost:</p>
        <ul className="dialog__list" aria-label="Unsaved documents">
          {question.items.map((item) => (
            <li key={`${item.projectId}\0${item.id}`}>
              {item.title}
              {named && <span className="dialog__note"> — {item.project}</span>}
            </li>
          ))}
        </ul>
      </ConfirmCard>
    );
  }
  if (question.kind === "goOn")
    return (
      <GoOnQuestion
        titleId={titleId}
        items={question.items}
        projects={[...new Set(question.items.map((i) => i.project))]}
        remember={question.remember}
        onAnswer={reply}
      />
    );
  if (question.kind === "unsaved") {
    const save = question.items.length > 1 ? "Save all" : "Save";
    return (
      <SaveQuestion
        titleId={titleId}
        title={`Save the changes before closing ${question.window ? "Kodare" : project}?`}
        items={question.items.map((item: UnsavedItem) => ({
          key: `${item.projectId}\0${item.id}`,
          text: (
            <>
              {item.title}
              {named && <span className="dialog__note"> — {item.project}</span>}
            </>
          ),
        }))}
        busy={busy}
        onAnswer={reply}
      >
        {question.items.some((i) => /^(decision|inbox)-answer:/.test(i.id)) && (
          <p className="dialog__note">
            {save} shows a decision&apos;s answer to confirm it, and does not close.
          </p>
        )}
        {busy && (
          <p className="dialog__note" role="status">
            Working…
          </p>
        )}
      </SaveQuestion>
    );
  }
  const subject = question.window ? "Kodare" : project;
  const title = `Close ${subject} and end running jobs?`;
  return (
    <ConfirmCard
      modal
      tone="danger"
      titleId={titleId}
      title={
        question.unknown !== undefined
          ? `Close ${question.window ? "Kodare" : "the project"} without checking for running jobs?`
          : title
      }
      confirm="Close anyway"
      onConfirm={() => reply("close")}
      onCancel={cancel}
    >
      {question.unknown !== undefined ? (
        <p>
          Could not check the terminals: {question.unknown}. Closing ends whatever runs in them.
        </p>
      ) : (
        <Jobs items={question.items} named={named} />
      )}
    </ConfirmCard>
  );
}
