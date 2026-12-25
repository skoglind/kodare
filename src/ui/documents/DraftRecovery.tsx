// A draft is the last copy of its text: Discard asks first, with Cancel focused. Restore never
// writes the file.
import { useState } from "react";
import { useStore } from "zustand";
import type { Draft } from "../../ipc/types";
import type { DraftsStoreApi } from "../../state/drafts";
import { shownPath } from "../../state/wirePath";
import { Button } from "../common/Button";
import { DialogCard } from "../common/DialogCard";
import { stampText } from "../../text/stamp";

function when(ms: number): string {
  return ms > 0 ? stampText(ms) : "unknown time";
}

function place(d: Draft): string {
  if (d.kind === "untitled" || d.path === null) return "new document";
  return d.root === "aiWorkspace" ? `AI workspace: ${shownPath(d.path)}` : shownPath(d.path);
}

export function DraftRecovery({
  drafts,
  onRestore,
}: {
  drafts: DraftsStoreApi;
  /** The card is in the notice strip, so the Documents panel may be hidden. */
  onRestore?(): void;
}) {
  const recovery = useStore(drafts, (s) => s.recovery);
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
            <span className="draft-recovery__ask">Discard {n} drafts for good?</span>
            <Button
              kind="danger"
              onClick={() => {
                setAsking(null);
                for (const d of recovery) void actions.discard(d.key);
              }}
            >
              Discard {n} drafts
            </Button>
            <Button autoFocus onClick={() => setAsking(null)}>
              Cancel
            </Button>
          </>
        ) : n > 1 ? (
          <Button onClick={() => setAsking("all")}>Discard all</Button>
        ) : null
      }
    >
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
                <span className="draft-recovery__ask">Discard this draft for good?</span>
                <Button
                  kind="danger"
                  aria-label={`Discard the draft of ${d.title}`}
                  onClick={() => {
                    setAsking(null);
                    void actions.discard(d.key);
                  }}
                >
                  Discard
                </Button>
                <Button autoFocus onClick={() => setAsking(null)}>
                  Cancel
                </Button>
              </span>
            ) : (
              <span className="draft-recovery__buttons">
                <Button
                  kind="primary"
                  aria-label={`Restore ${d.title}`}
                  onClick={() => {
                    onRestore?.();
                    void actions.restore(d.key);
                  }}
                >
                  Restore
                </Button>
                <Button
                  aria-label={`Discard the draft of ${d.title}`}
                  onClick={() => setAsking(d.key)}
                >
                  Discard
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </DialogCard>
  );
}
