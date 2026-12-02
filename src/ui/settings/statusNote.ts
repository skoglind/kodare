// Where a Settings section says how an action went (TASK-000085): what succeeded ("Saved.", "Site confirmed.") is a
// green notice in the toast at the bottom right that counts down and goes, not small text in the section; what failed
// stays the section's line beside the control (role alert), and so does a step still running ("Saving…", a text
// ending in "…": it is replaced by the outcome). Outside the app (a component test without the toast)
// both stay the line, as before.
import { createContext, useCallback, useContext, useState } from "react";

/** Shows a success notice in the toast (the app's `notify(text, "success")`). */
export const SuccessToast = createContext<((text: string) => void) | null>(null);

/** A section's outcome: `{ error, text }` or `{ ok, text }`. */
export type StatusNote = { text: string } & ({ error: boolean } | { ok: boolean });

const succeeded = (n: StatusNote): boolean =>
  ("error" in n ? !n.error : n.ok) && !n.text.endsWith("\u2026");

/** Like `useState<T | null>(null)` for a section's outcome line, with a success sent to the toast instead. */
export function useStatusNote<T extends StatusNote>(): [T | null, (note: T | null) => void] {
  const toast = useContext(SuccessToast);
  const [note, setShown] = useState<T | null>(null);
  const setNote = useCallback(
    (next: T | null) => {
      if (next !== null && toast && succeeded(next)) {
        toast(next.text);
        setShown(null);
      } else setShown(next);
    },
    [toast],
  );
  return [note, setNote];
}
