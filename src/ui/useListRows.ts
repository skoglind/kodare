// The rows of tasks or decisions: one tab stop with roving focus, which stays when a row moves or goes, and comes back
// from the opened document with Esc (rowFocus.ts).
import { useEffect, useRef, type FocusEvent, type KeyboardEvent } from "react";
import { isText } from "../state/keptView";
import { rowForKey } from "./common/useRovingRows";
import { registerRowFocus, type RowKind } from "./rowFocus";
import { useHeldRow } from "./useHeldRow";
import { useKept } from "./useKept";

interface ListRows {
  /** The row that is the tab stop (the current one, else the first). */
  focusId: string | null;
  setCurrent(id: string): void;
  /** Also makes it current; false when it does not show. */
  focusRow(id: string): boolean;
  rowRef(id: string): (el: HTMLButtonElement | null) => void;
  onFocus(id: string): void;
  onBlur(e: FocusEvent<HTMLElement>): void;
  /** When mounted. */
  rowOf(id: string): HTMLButtonElement | undefined;
  /** Up/Down/Home/End without modifiers; true when the key was handled. */
  navigate(e: KeyboardEvent): boolean;
}

/** `kept`: the name its row is kept under. `none` takes the focus when the row that had it was the last one. */
export function useListRows(
  kind: RowKind,
  projectId: string,
  kept: string,
  order: readonly string[],
  none?: () => void,
): ListRows {
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const refs = useRef(new Map<string, (el: HTMLButtonElement | null) => void>());
  const [current, setCurrent] = useKept<string | null>(projectId, kept, isText, null);
  const focusId = current !== null && order.includes(current) ? current : (order[0] ?? null);

  const focusRow = (id: string): boolean => {
    const row = rows.current.get(id);
    if (!row || !row.isConnected || row.closest("[hidden]")) return false;
    setCurrent(id);
    row.focus();
    return true;
  };
  const focusRef = useRef(focusRow);
  focusRef.current = focusRow;

  useEffect(
    () => registerRowFocus(kind, projectId, (id) => focusRef.current(id)),
    [kind, projectId],
  );

  const { hold, release } = useHeldRow(order, focusRow, none);

  return {
    focusId,
    setCurrent,
    focusRow,
    onFocus: (id) => {
      hold(id);
      setCurrent(id);
    },
    onBlur: release,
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
      if (focusId === null) return false;
      const next = rowForKey(e, order.indexOf(focusId), order.length);
      if (next === null) return false;
      e.preventDefault();
      focusRow(order[next]!);
      return true;
    },
  };
}
