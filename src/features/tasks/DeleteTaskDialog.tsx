// Deleting removes the task's file for good and retires its ID. A refusal (the task changed since
// it was shown, the gate) stays in the card with the reason.
import { ConfirmCard } from "../../ui/common/DialogCard";
import { useAction } from "../../ui/useAction";
import { visible } from "../../text/visible";

interface DeleteTaskDialogProps {
  taskId: string;
  title: string;
  /** Rejects with the reason when refused. */
  onDelete(): Promise<void>;
  /** `deleted` false: cancelled. */
  onClose(deleted: boolean): void;
}

export function DeleteTaskDialog({ taskId, title, onDelete, onClose }: DeleteTaskDialogProps) {
  const { busy, error, run } = useAction();
  return (
    <ConfirmCard
      modal
      tone="danger"
      label={`Delete ${taskId}`}
      title={`Delete ${taskId}?`}
      confirm={busy ? "Deleting…" : "Delete"}
      busy={busy}
      onConfirm={() => run(onDelete, () => onClose(true))}
      onCancel={() => onClose(false)}
      error={error && `Could not delete ${taskId}: ${error}`}
    >
      <p>
        <q>{visible(title) || taskId}</q> and its log are deleted for good.
      </p>
    </ConfirmCard>
  );
}
