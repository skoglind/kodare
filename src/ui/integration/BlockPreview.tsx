import type { ReactNode } from "react";
import { Button } from "../common/Button";
import { DialogCard } from "../common/DialogCard";
import { comparison } from "../documents/compare";
import { DiffLines } from "../documents/DiffView";

/** What Kodare is about to change in a file, seen before it is written. */
export function BlockPreview({
  title,
  intro,
  before,
  after,
  confirmLabel,
  busy = false,
  error = null,
  onConfirm,
  onCancel,
}: {
  title: string;
  intro: ReactNode;
  /** null: nothing is there yet. */
  before: string | null;
  after: string;
  confirmLabel: string;
  busy?: boolean;
  error?: string | null;
  onConfirm(): void;
  onCancel(): void;
}) {
  const diff = comparison(before ?? "", after);
  return (
    <DialogCard
      modal
      role="dialog"
      title={title}
      onEscape={onCancel}
      error={error}
      actions={
        <>
          <Button kind="primary" busy={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
          <Button autoFocus busy={busy} onClick={onCancel}>
            Cancel
          </Button>
        </>
      }
    >
      <p>{intro}</p>
      {diff.kind === "tooLarge" ? (
        <p className="dialog__note">Too many differences to show.</p>
      ) : (
        <DiffLines
          lines={diff.kind === "diff" ? diff.lines : []}
          label="Changes"
          empty="No changes."
        />
      )}
    </DialogCard>
  );
}
