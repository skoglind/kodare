import { useState } from "react";
import { Button } from "../../ui/common/Button";
import { ErrorLine } from "../../ui/common/loadStates";
import { deliveredText, type DeliveryHow } from "../../ui/integration/initDelivery";
import { useAction } from "../../ui/useAction";
import type { TaskNotify } from "./archiveTask";

/** `start` keeps the limit of tasks in progress. */
const doLine = (taskId: string): string =>
  `Do ${taskId}: read it with \`kodare-task show ${taskId}\`, start it with \`kodare-task start ${taskId}\` and work on it. ` +
  `If the start is refused, tell me why and stop.`;

export function AskToDo({
  agent,
  projectId,
  taskId,
  give,
  notify,
}: {
  agent: string;
  projectId: string;
  taskId: string;
  give(line: string): Promise<DeliveryHow>;
  notify?: TaskNotify;
}) {
  const { busy, error, run } = useAction();
  // Until the agent has started the task, and the button goes: a second press would ask twice.
  const [asked, setAsked] = useState(false);
  return (
    <>
      <div className="task-doc__actions">
        <Button
          kind="primary"
          busy={busy}
          aria-disabled={asked || undefined}
          onClick={() => {
            if (asked) return;
            run(() =>
              give(doLine(taskId)).then((how) => {
                setAsked(true);
                notify?.(deliveredText(how, projectId), "success");
              }),
            );
          }}
        >
          {asked ? "Asked" : `Ask ${agent} to do this`}
        </Button>
      </div>
      {error && <ErrorLine>Not asked: {error}</ErrorLine>}
    </>
  );
}
