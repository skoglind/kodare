import { useStore } from "zustand";
import type { RunNoticeStoreApi } from "../state/runNotice";
import { Button } from "./common/Button";

export function RunNoticeCard({
  notice: store,
  onDiagnostics,
}: {
  notice: RunNoticeStoreApi;
  onDiagnostics(): void;
}) {
  const notice = useStore(store, (s) => s.notice);
  if (!notice) return null;
  return (
    // The name is on a plain box around the row: see the rows in controls.css.
    <div role="group" aria-label="How Kodare last ended" data-run-notice={notice.kind}>
      <div className={`notice notice--run${notice.diagnostics ? " notice--blocking" : ""}`}>
        <div className="notice__text">
          <p className="notice__line">{notice.text}</p>
          {notice.diagnostics && (
            <div className="notice__actions">
              <Button onClick={onDiagnostics}>Copy diagnostics</Button>
            </div>
          )}
        </div>
        <Button
          kind="icon"
          className="notice__dismiss"
          aria-label="Dismiss the notice about how Kodare last ended"
          onClick={store.getState().dismiss}
        >
          ×
        </Button>
      </div>
    </div>
  );
}
