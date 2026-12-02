// The text notices' levels, expiry and bound (T-INV-59, UX-10). Pure: the project store keeps the list, the notice
// area (src/ui/Notices.tsx) renders it and runs the expiry.
//
// - Four levels with their own look: `success` (green: a setting saved, TASK-000085), `info` (something done, a hint:
//   "Copied …"), `warning` (the default: something did not work or needs attention) and `error` (work may be lost: a
//   save failed, an internal error).
// - Success and info notices are the toast at the bottom right (DEC-000038) and expire — after SUCCESS_EXPIRY_MS and
//   INFO_EXPIRY_MS, counting down visibly — while the pointer and the focus are away from it; warnings and errors are
//   in the notice strip at the top and stay until dismissed.
// - The list holds at most MAX_NOTICES; past that, the oldest notice of the lowest level goes first.
// - A notice whose text is already shown is not added again; an info one moves to the end (its expiry starts again),
//   and a higher level replaces a lower one's.

export type NoticeLevel = "success" | "info" | "warning" | "error";

export interface Notice {
  id: number;
  text: string;
  level: NoticeLevel;
}

/** How long an info notice stays (ms) while nothing holds the notice area. */
export const INFO_EXPIRY_MS = 8_000;

/** How long a success notice ("Saved.") stays (ms) while nothing holds the notice area. */
export const SUCCESS_EXPIRY_MS = 4_000;

/** Whether notices of `level` expire (the toast's); the others wait in the strip until dismissed. */
export const expires = (level: NoticeLevel): boolean => level === "success" || level === "info";

/** How long a notice of an expiring level stays. */
export const expiryMs = (level: NoticeLevel): number =>
  level === "success" ? SUCCESS_EXPIRY_MS : INFO_EXPIRY_MS;

/** The most text notices kept at once. */
export const MAX_NOTICES = 8;

const RANK: Record<NoticeLevel, number> = { success: 0, info: 0, warning: 1, error: 2 };

/** The list with `notice` added (see the rules above); the same list when nothing changes. */
export function addNotice(list: readonly Notice[], notice: Notice): readonly Notice[] {
  const same = list.find((n) => n.text === notice.text);
  if (same) {
    if (RANK[notice.level] > RANK[same.level])
      return list.map((n) => (n === same ? { ...same, level: notice.level } : n));
    if (!expires(same.level)) return list;
    // Shown again: to the end, with a fresh id (and expiry).
    return [...list.filter((n) => n !== same), { ...same, id: notice.id }];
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
