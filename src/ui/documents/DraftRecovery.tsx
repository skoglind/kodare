// Drafts of unsaved documents found when the project opened (J12, D-144): a card in the notice strip (TASK-000085; warning tone,
// T-UI-01) listing each draft with Restore and Discard. Non-blocking: the documents work while it is shown. Restore
// opens the document with the draft as unsaved changes (the file is written only by Save); Discard deletes the draft
// after a question — a draft is the last copy of that text (T-INV-03, DOC-27): Discard and Discard all ask in place,
// with Cancel focused.
import { useState } from "react";
import { useStore } from "zustand";
import type { Draft } from "../../ipc/types";
import type { DraftsStoreApi } from "../../state/drafts";
import { shownPath } from "../../state/wirePath";
import { DialogButton, DialogCard } from "../common/DialogCard";

/** When a draft was written, as local date and time. */
function when(ms: number): string {
  return ms > 0 ? new Date(ms).toLocaleString() : "unknown time";
}

/** Where the draft's document is: its path (the AI workspace's marked), or "new document". */
function place(d: Draft): string {
  if (d.kind === "untitled" || d.path === null) return "new document, not saved yet";
  return d.root === "aiWorkspace"
    ? `AI workspace: ${shownPath(d.path)}`
    : d.root === "prompts"
      ? `Kodare's prompts: ${shownPath(d.path)}`
      : shownPath(d.path);
}

export function DraftRecovery({
  drafts,
  onRestore,
}: {
  drafts: DraftsStoreApi;
  /** After Restore: shows the Documents panel (the card is in the notice strip, the panel may be hidden). */
  onRestore?(): void;
}) {
  const recovery = useStore(drafts, (s) => s.recovery);
  // What waits for a confirmation: one draft (its key) or all of them.
  const [asking, setAsking] = useState<string | "all" | null>(null);
  if (recovery.length === 0) return null;
  const actions = drafts.getState();
  const n = recovery.length;
  return (
    <DialogCard
      tone="warning"
      className="draft-recovery"
      label="Recover unsaved changes"
      title="Unsaved changes from an earlier session"
      actions={
        asking === "all" ? (
          <>
            <span className="draft-recovery__ask">
              Delete {n} drafts? Their text cannot be restored.
            </span>
            <DialogButton
              kind="danger"
              onClick={() => {
                setAsking(null);
                for (const d of recovery) void actions.discard(d.key);
              }}
            >
              Delete {n} drafts
            </DialogButton>
            <DialogButton autoFocus onClick={() => setAsking(null)}>
              Cancel
            </DialogButton>
          </>
        ) : n > 1 ? (
          <DialogButton onClick={() => setAsking("all")}>Discard all</DialogButton>
        ) : null
      }
    >
      <p>
        Kodare kept drafts of these documents when it last ended without saving them. Restore opens
        a document with its draft as unsaved changes (the file on disk changes only when you save);
        Discard deletes the draft.
      </p>
      <ul className="draft-recovery__list">
        {recovery.map((d) => (
          <li key={d.key} className="draft-recovery__item">
            <span className="draft-recovery__name">
              <strong>{d.title}</strong>
              <span className="draft-recovery__meta">
                {place(d)} · {when(d.savedMs)}
              </span>
            </span>
            {asking === d.key ? (
              <span className="draft-recovery__buttons">
                <span className="draft-recovery__ask">
                  Delete this draft? Its text cannot be restored.
                </span>
                <DialogButton
                  kind="danger"
                  aria-label={`Delete the draft of ${d.title}`}
                  onClick={() => {
                    setAsking(null);
                    void actions.discard(d.key);
                  }}
                >
                  Delete
                </DialogButton>
                <DialogButton autoFocus onClick={() => setAsking(null)}>
                  Cancel
                </DialogButton>
              </span>
            ) : (
              <span className="draft-recovery__buttons">
                <DialogButton
                  kind="accent"
                  aria-label={`Restore ${d.title}`}
                  onClick={() => {
                    onRestore?.();
                    void actions.restore(d.key);
                  }}
                >
                  Restore
                </DialogButton>
                <DialogButton
                  aria-label={`Discard the draft of ${d.title}`}
                  onClick={() => setAsking(d.key)}
                >
                  Discard
                </DialogButton>
              </span>
            )}
          </li>
        ))}
      </ul>
    </DialogCard>
  );
}
