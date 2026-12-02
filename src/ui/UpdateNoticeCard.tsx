// "Kodare X is available" (T-INV-27, SEC-04, DEC-000016) in Kodare's notice area: how this install is updated and the
// release page, opened in the system browser.
import { useStore } from "zustand";
import { updateHeadline, updateHow, type UpdateNoticeStoreApi } from "../state/updateNotice";
import { DialogButton } from "./common/DialogCard";

export function UpdateNoticeCard({
  notice: store,
  openUrl,
}: {
  notice: UpdateNoticeStoreApi;
  /** Opens the release page in the system browser; without it the address is shown as text. */
  openUrl?(url: string): Promise<void>;
}) {
  const notice = useStore(store, (s) => s.notice);
  if (!notice) return null;
  return (
    <div
      className="notice notice--update"
      role="group"
      aria-label="New version available"
      data-update-notice={notice.latest}
    >
      <div className="notice__text">
        <p className="notice__line">{updateHeadline(notice)}</p>
        <p className="notice__line">{updateHow(notice.install)}</p>
        <div className="notice__actions">
          {openUrl ? (
            <DialogButton kind="accent" onClick={() => void openUrl(notice.url)}>
              Open the release page
            </DialogButton>
          ) : (
            <span>{notice.url}</span>
          )}
        </div>
      </div>
      <button
        type="button"
        className="notice__dismiss"
        aria-label="Dismiss the new version notice"
        onClick={() => store.getState().dismiss()}
      >
        ×
      </button>
    </div>
  );
}
