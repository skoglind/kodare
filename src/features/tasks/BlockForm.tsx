import { useEffect, useRef } from "react";
import { setFormText } from "../../state/formTexts";
import { Button } from "../../ui/common/Button";
import { useFormText } from "../../ui/useFormText";
import { REASON_MAX } from "./store";

const box = (taskId: string) => `view:task:${taskId}\nblock`;

/** Once the task has another status. */
export const forgetReason = (projectId: string, taskId: string) =>
  setFormText(projectId, box(taskId), "");

/** In a task's row and in its document. What was written is there again after Cancel, too. */
export function BlockForm({
  projectId,
  taskId,
  className,
  onBlock,
  onCancel,
}: {
  projectId: string;
  taskId: string;
  className: string;
  /** Closes the form itself once it is written: a refused one keeps the reason. */
  onBlock(reason: string): unknown;
  onCancel(): void;
}) {
  const [reason, setReason] = useFormText(projectId, box(taskId));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <form
      className={className}
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim() !== "") onBlock(reason.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <input
        ref={input}
        type="text"
        aria-label={`Why is ${taskId} blocked?`}
        placeholder="Why is it blocked?"
        maxLength={REASON_MAX}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <Button type="submit" disabled={reason.trim() === ""}>
        Block
      </Button>
      <Button onClick={onCancel}>Cancel</Button>
    </form>
  );
}
