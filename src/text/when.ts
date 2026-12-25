import { stampText } from "./stamp";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * For durations only: setting the computer's clock does not move it, as it does `Date.now()`; it
 * stands still while the computer sleeps.
 */
export const monotonic = (): number => performance.now();

export const clockText = (d: Date): string =>
  `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** "14:05", "Mon 14:05", "2026-12-03 14:05": as much as tells it from now. */
export function whenText(ms: number, now: Date): string {
  const d = new Date(ms);
  if (d.toDateString() === now.toDateString()) return clockText(d);
  const days = Math.abs(ms - now.getTime()) / 86_400_000;
  return days < 6 ? `${DAYS[d.getDay()]} ${clockText(d)}` : stampText(ms);
}
