// What succeeded is a notice in the toast; what failed stays the section's line beside the control.
// Without a toast (the set-up guide stands outside it) a success stays the line.
import { createContext, useCallback, useContext, useState } from "react";

export const SuccessToast = createContext<((text: string) => void) | null>(null);

export interface StatusNote {
  text: string;
  error: boolean;
}

/** Like `useState<T | null>(null)`, with a success sent to the toast instead. */
export function useStatusNote<T extends StatusNote = StatusNote>(): [
  T | null,
  (note: T | null) => void,
] {
  const toast = useContext(SuccessToast);
  const [note, setShown] = useState<T | null>(null);
  const setNote = useCallback(
    (next: T | null) => {
      if (next !== null && toast && !next.error) {
        toast(next.text);
        setShown(null);
      } else setShown(next);
    },
    [toast],
  );
  return [note, setNote];
}
