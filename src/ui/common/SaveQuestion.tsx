import { useState, type ReactNode } from "react";
import { Button } from "./Button";
import { DialogCard } from "./DialogCard";

export type SaveAnswer = "save" | "discard" | "cancel";

/** The one question when unsaved work is closed. Save has the focus; Escape is Cancel. */
export function SaveQuestion({
  title,
  titleId,
  items,
  itemsLabel = "Unsaved documents",
  busy: held = false,
  onAnswer,
  children,
}: {
  title: ReactNode;
  titleId?: string;
  /** Named below the title; without them the title names the one. */
  items?: readonly { key: string; text: ReactNode }[];
  itemsLabel?: string;
  /** An answer is being carried out. */
  busy?: boolean;
  /** The answers wait while a save it returns runs. */
  onAnswer(answer: SaveAnswer): void | Promise<unknown>;
  children?: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const busy = held || saving;
  const save = () => {
    const saved = onAnswer("save");
    if (!saved) return;
    setSaving(true);
    const done = () => setSaving(false);
    saved.then(done, done);
  };
  return (
    <DialogCard
      modal
      tone="warning"
      titleId={titleId}
      title={title}
      onEscape={() => {
        if (!busy) void onAnswer("cancel");
      }}
      actions={
        <>
          <Button kind="primary" autoFocus busy={busy} onClick={save}>
            {items && items.length > 1 ? "Save all" : "Save"}
          </Button>
          <Button busy={busy} onClick={() => void onAnswer("discard")}>
            Discard
          </Button>
          <Button busy={busy} onClick={() => void onAnswer("cancel")}>
            Cancel
          </Button>
        </>
      }
    >
      {items && (
        <ul className="dialog__list" aria-label={itemsLabel}>
          {items.map((i) => (
            <li key={i.key}>{i.text}</li>
          ))}
        </ul>
      )}
      {children}
    </DialogCard>
  );
}
