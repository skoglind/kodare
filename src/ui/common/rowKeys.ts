// Keys inside a control that is one Tab stop.
import { monotonic } from "../../text/when";

/** In a row of tabs: the place the key leads to, null for another key. */
export function tabRowKey(
  e: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean },
  at: number,
  count: number,
): number | null {
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  if (e.key === "ArrowRight") return (at + 1) % count;
  if (e.key === "ArrowLeft") return (at - 1 + count) % count;
  if (e.key === "Home") return 0;
  if (e.key === "End") return count - 1;
  return null;
}

const TYPED_MS = 500;

export interface Typed {
  text: string;
  at: number;
}

export const isTyping = (typed: Typed, within = TYPED_MS): boolean =>
  typed.text !== "" && monotonic() - typed.at < within;

/**
 * The label that starts with what is typed, -1 without one; `from` (-1: none) stays while it does. One letter typed again steps through its
 * matches.
 */
export function typedMatch(
  typed: Typed,
  key: string,
  labels: readonly string[],
  from: number,
  within = TYPED_MS,
): number {
  const text = (isTyping(typed, within) ? typed.text : "") + key;
  typed.text = text;
  typed.at = monotonic();
  const repeated = [...text].every((c) => c === text[0]);
  const prefix = (repeated ? text[0]! : text).toLowerCase();
  const start = repeated ? from + 1 : Math.max(from, 0);
  for (let n = 0; n < labels.length; n++) {
    const i = (start + n) % labels.length;
    if (labels[i]!.toLowerCase().startsWith(prefix)) return i;
  }
  return -1;
}
