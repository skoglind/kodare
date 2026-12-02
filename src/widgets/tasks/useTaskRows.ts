// The rows of a task list as one tab stop with roving focus (T-TASK-d, like the Decisions widget): Up/Down, Home/End
// move between the rows in `order`; the task document's Esc comes back to the row (focusReturn.ts).
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { registerTaskRowFocus } from "./focusReturn";

export interface TaskRows {
  /** The row that is the tab stop (the current one, else the first). */
  focusId: string | null;
  setCurrent(id: string): void;
  /** Focuses a row (and makes it current); false when it is not in the page. */
  focusRow(id: string): boolean;
  /** The ref callback of a row's button. */
  rowRef(id: string): (el: HTMLButtonElement | null) => void;
  /** The element of a row, when mounted. */
  rowOf(id: string): HTMLButtonElement | undefined;
  /** Up/Down/Home/End without modifiers; true when the key was handled. */
  navigate(e: KeyboardEvent): boolean;
}

export function useTaskRows(projectId: string, order: readonly string[]): TaskRows {
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const refs = useRef(new Map<string, (el: HTMLButtonElement | null) => void>());
  const [current, setCurrent] = useState<string | null>(null);
  const focusId = current !== null && order.includes(current) ? current : (order[0] ?? null);

  const focusRow = (id: string): boolean => {
    const row = rows.current.get(id);
    if (!row || !row.isConnected) return false;
    setCurrent(id);
    row.focus();
    return true;
  };
  const focusRef = useRef(focusRow);
  focusRef.current = focusRow;

  useEffect(
    () => registerTaskRowFocus(projectId, (taskId) => focusRef.current(taskId)),
    [projectId],
  );

  return {
    focusId,
    setCurrent,
    focusRow,
    rowRef(id) {
      let ref = refs.current.get(id);
      if (!ref) {
        ref = (el) => {
          if (el) rows.current.set(id, el);
          else rows.current.delete(id);
        };
        refs.current.set(id, ref);
      }
      return ref;
    },
    rowOf: (id) => rows.current.get(id),
    navigate(e) {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
      if (order.length === 0 || focusId === null) return false;
      const at = order.indexOf(focusId);
      let next: number;
      if (e.key === "ArrowDown") next = Math.min(order.length - 1, at + 1);
      else if (e.key === "ArrowUp") next = Math.max(0, at - 1);
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = order.length - 1;
      else return false;
      e.preventDefault();
      focusRow(order[next]!);
      return true;
    },
  };
}
