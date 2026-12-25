import { toIpcError } from "../ipc/errors";
import type { NoticeLevel } from "../state/notices";

/** A missing service means the helper does nothing. */
interface NoticeActions {
  copy?(text: string): Promise<void>;
  openUrl?(url: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
}

export function copyWithNotice(actions: NoticeActions, text: string, what: string): void {
  actions.copy?.(text).then(
    () => actions.notify?.(`Copied ${what}`, "info"),
    (e: unknown) => actions.notify?.(`Could not copy ${what}: ${toIpcError(e).message}`, "error"),
  );
}

export function openWithNotice(actions: NoticeActions, url: string): void {
  actions
    .openUrl?.(url)
    .catch((e: unknown) =>
      actions.notify?.(`Could not open the link: ${toIpcError(e).message}`, "error"),
    );
}
