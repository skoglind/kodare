import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { TaskEntry } from "../../ipc/types";
import { Button } from "../../ui/common/Button";
import { DONE_SHOWN } from "./store";

/** The latest of the done tasks, with a button for the rest. `focus` goes to the first it brings, as the button is gone. */
export function useDoneShown(
  done: readonly TaskEntry[],
  focus: (id: string) => void,
): { shown: readonly TaskEntry[]; more: ReactNode } {
  const [all, setAll] = useState(false);
  const next = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (next.current !== null) focus(next.current);
    next.current = null;
  });
  if (all || done.length <= DONE_SHOWN) return { shown: done, more: null };
  const more = (
    <Button
      onClick={() => {
        next.current = done[DONE_SHOWN]!.id;
        setAll(true);
      }}
    >
      Show all ({done.length})
    </Button>
  );
  return { shown: done.slice(0, DONE_SHOWN), more };
}
