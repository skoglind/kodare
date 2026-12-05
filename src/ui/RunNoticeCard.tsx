// The notice about how Kodare's last run or page ended (T-INV-16, STAB-03), in Kodare's notice area: the text, Copy
// diagnostics after a crash or a stopped page, and — once, while drafts are off — "Keep drafts" (DEC-000015).
import { useStore } from "zustand";
import type { RunNoticeStoreApi } from "../state/runNotice";
import { DRAFTS_OFFER } from "../state/runNotice";
import { DialogButton } from "./common/DialogCard";

export function RunNoticeCard({
  notice: store,
  onDiagnostics,
}: {
  notice: RunNoticeStoreApi;
  /** Opens "Copy diagnostics"; absent where the report cannot be gathered. */
  onDiagnostics?: () => void;
}) {
  const notice = useStore(store, (s) => s.notice);
  const drafts = useStore(store, (s) => s.drafts);
  if (!notice) return null;
  const { dismiss, keepDrafts } = store.getState();
  const offerLine =
    drafts.kind === "on"
      ? "Drafts of unsaved documents are kept from now on (Settings › Global › Editor and documents)."
      : drafts.kind === "saving"
        ? "Turning on drafts…"
        : drafts.kind === "failed"
          ? `Could not turn on drafts: ${drafts.message}`
          : DRAFTS_OFFER;
  const showDiagnostics = notice.diagnostics && onDiagnostics;
  const showKeep = notice.offerDrafts && drafts.kind !== "on";
  return (
    <div
      className={`notice notice--run${notice.diagnostics ? " notice--blocking" : ""}`}
      role="group"
      aria-label="How Kodare last ended"
      data-run-notice={notice.kind}
    >
      <div className="notice__text">
        <p className="notice__line">{notice.text}</p>
        {notice.offerDrafts && <p className="notice__line">{offerLine}</p>}
        {(showDiagnostics || showKeep) && (
          <div className="notice__actions">
            {showKeep && (
              <DialogButton
                kind="accent"
                disabled={drafts.kind === "saving"}
                onClick={() => void keepDrafts()}
              >
                Keep drafts
              </DialogButton>
            )}
            {showDiagnostics && (
              <DialogButton kind="neutral" onClick={onDiagnostics}>
                Copy diagnostics
              </DialogButton>
            )}
          </div>
        )}
      </div>
      <button
        type="button"
        className="notice__dismiss"
        aria-label="Dismiss the notice about how Kodare last ended"
        onClick={dismiss}
      >
        ×
      </button>
    </div>
  );
}
