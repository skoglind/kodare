// The confirmation before a task is deleted (TASK-000050): the Tasks tab's and the Tasks widget's row menus and the
// task document ask it. Deleting removes the task's file for good and retires its ID (`tasks/deleted.yaml`); a done
// task can be archived instead. Cancel has the focus (a destructive question, D-142); Escape cancels. A refusal (the
// task changed since it was shown, the gate) stays in the card with the reason.
import { useState } from "react";
import { DialogButton, DialogCard } from "../../ui/common/DialogCard";
import { visible } from "../git/visible";

export interface DeleteTaskDialogProps {
  taskId: string;
  title: string;
  /** Whether the task is done (the text then offers the archive instead). */
  done?: boolean;
  /** Deletes it; rejects with the reason when refused. */
  onDelete(): Promise<void>;
  /** The card closes: deleted or cancelled. */
  onClose(deleted: boolean): void;
}

export function DeleteTaskDialog({
  taskId,
  title,
  done,
  onDelete,
  onClose,
}: DeleteTaskDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    onDelete().then(
      () => onClose(true),
      (e: unknown) => {
        setBusy(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  return (
    <DialogCard
      modal
      tone="danger"
      label={`Delete ${taskId}`}
      title={`Delete ${taskId}?`}
      onEscape={() => onClose(false)}
      actions={
        <>
          <DialogButton kind="danger" onClick={confirm} disabled={busy}>
            {busy ? "Deleting…" : "Delete"}
          </DialogButton>
          <DialogButton autoFocus onClick={() => onClose(false)}>
            Cancel
          </DialogButton>
        </>
      }
      after={
        error !== null && (
          <p className="task-doc__error" role="alert">
            Could not delete {taskId}: {visible(error)}
          </p>
        )
      }
    >
      <p>
        <q>{visible(title) || taskId}</q> and its log are removed from <code>tasks/</code> for good,
        and no new task takes the ID {taskId}.{" "}
        {done
          ? "To keep it out of the way but readable, archive it instead."
          : "To keep a record of it, move it to Done instead."}
      </p>
    </DialogCard>
  );
}
