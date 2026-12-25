// The text notices' levels, expiry and bound; src/ui/Notices.tsx renders them. `success` and `info` are a toast and
// expire while neither the pointer nor the focus is on it; `warning` (the default) and `error` (work may be lost)
// stay in the strip at the top until dismissed.

export type NoticeLevel = "success" | "info" | "warning" | "error";

/** One button in a notice, which it also closes. */
export interface NoticeAction {
  label: string;
  run(): void;
  /** The notice does not go by itself: this is the next step. */
  stays?: boolean;
}

export interface Notice {
  id: number;
  text: string;
  level: NoticeLevel;
  action?: NoticeAction;
  key?: string;
}

export const INFO_EXPIRY_MS = 8_000;

export const SUCCESS_EXPIRY_MS = 4_000;

export const expires = (level: NoticeLevel): boolean => level === "success" || level === "info";

export const expiryMs = (level: NoticeLevel): number =>
  level === "success" ? SUCCESS_EXPIRY_MS : INFO_EXPIRY_MS;

/** Past that, the oldest notice of the lowest level goes first. */
const MAX_NOTICES = 8;

const RANK: Record<NoticeLevel, number> = { success: 0, info: 0, warning: 1, error: 2 };

/**
 * A notice takes the place of the one with the same `key`. A text already shown is not added again: an info one
 * moves to the end, a higher level replaces a lower one's. The same list when nothing changes.
 */
export function addNotice(shown: readonly Notice[], notice: Notice): readonly Notice[] {
  const list = notice.key === undefined ? shown : shown.filter((n) => n.key !== notice.key);
  const same = list.find((n) => n.text === notice.text);
  if (same) {
    if (RANK[notice.level] > RANK[same.level])
      return list.map((n) => (n === same ? { ...same, level: notice.level } : n));
    if (!expires(same.level)) return list;
    // A fresh id restarts the expiry.
    return [...list.filter((n) => n !== same), { ...same, id: notice.id, action: notice.action }];
  }
  const next = [...list, notice];
  while (next.length > MAX_NOTICES) {
    const lowest = Math.min(...next.map((n) => RANK[n.level]));
    next.splice(
      next.findIndex((n) => RANK[n.level] === lowest),
      1,
    );
  }
  return next;
}
