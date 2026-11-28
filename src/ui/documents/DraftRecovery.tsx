// Drafts of unsaved documents found when the project opened (J12, D-144): a card above the documents (warning tone,
// T-UI-01) listing each draft with Restore and Discard. Non-blocking: the documents work while it is shown. Restore
// opens the document with the draft as unsaved changes (the file is written only by Save); Discard deletes the draft.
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
  return d.root === "aiWorkspace" ? `AI workspace: ${shownPath(d.path)}` : shownPath(d.path);
}

export function DraftRecovery({ drafts }: { drafts: DraftsStoreApi }) {
  const recovery = useStore(drafts, (s) => s.recovery);
  if (recovery.length === 0) return null;
  const actions = drafts.getState();
  return (
    <DialogCard
      tone="warning"
      className="draft-recovery"
      label="Recover unsaved changes"
      title="Unsaved changes from an earlier session"
      actions={
        recovery.length > 1 ? (
          <DialogButton
            onClick={() => {
              for (const d of recovery) void actions.discard(d.key);
            }}
          >
            Discard all
          </DialogButton>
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
            <span className="draft-recovery__buttons">
              <DialogButton
                kind="accent"
                aria-label={`Restore ${d.title}`}
                onClick={() => void actions.restore(d.key)}
              >
                Restore
              </DialogButton>
              <DialogButton
                aria-label={`Discard the draft of ${d.title}`}
                onClick={() => void actions.discard(d.key)}
              >
                Discard
              </DialogButton>
            </span>
          </li>
        ))}
      </ul>
    </DialogCard>
  );
}
