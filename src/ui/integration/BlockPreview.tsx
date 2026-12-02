// The preview of a change to a managed block (ADR-0008, REQ-INT-05, AC-M8-06): the file before and after as a diff,
// and the user's confirmation. Used for KODARE.md's section and the CLAUDE.md block.
import { useId } from "react";
import { comparison } from "../documents/compare";
import { DiffLines } from "../documents/DiffView";
import { Dialog } from "../Dialog";

export function BlockPreview({
  title,
  intro,
  before,
  after,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  intro: string;
  before: string;
  after: string;
  confirmLabel: string;
  onConfirm(): void;
  onCancel(): void;
}) {
  const titleId = useId();
  const diff = comparison(before, after);
  return (
    <Dialog role="dialog" labelId={titleId} onEscape={onCancel}>
      <p id={titleId} className="dialog__title">
        {title}
      </p>
      <p>{intro} Lines with − go, lines with + come.</p>
      {diff.kind === "tooLarge" ? (
        <p className="dialog__note">Too many differences to show.</p>
      ) : (
        <DiffLines
          lines={diff.kind === "diff" ? diff.lines : []}
          label="Changes"
          empty="No changes."
        />
      )}
      <div className="dialog__buttons">
        <button type="button" onClick={onConfirm}>
          {confirmLabel}
        </button>
        <button type="button" autoFocus onClick={onCancel}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
