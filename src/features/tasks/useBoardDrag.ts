import { useRef, useState } from "react";
import type { TaskEntry, TaskStatus } from "../../ipc/types";
import { usePointerDrag } from "../../ui/usePointerDrag";

/** A column, and in Todo the gap (0 = above the first card). */
export interface DropTarget {
  status: TaskStatus;
  gap: number | null;
}

/** Null outside the board. `lastGap`: the gap last shown. */
function dropTargetAt(
  board: HTMLElement | null,
  x: number,
  y: number,
  lastGap: number | null,
): DropTarget | null {
  const under = document.elementFromPoint(x, y) ?? null;
  if (!under || !board?.contains(under)) return null;
  const column = under.closest<HTMLElement>("[data-board-column]");
  if (!column) return null;
  const status = column.dataset.boardColumn as TaskStatus;
  if (status !== "todo") return { status, gap: null };
  const card = under.closest<HTMLElement>("[data-todo-index]");
  if (!card) {
    // Below the last card (or an empty Todo): the end; between two cards: the gap last shown.
    const list = column.querySelector("ul");
    const last = list?.lastElementChild?.getBoundingClientRect();
    const end = column.querySelectorAll("[data-todo-index]").length;
    return { status, gap: !last || y > last.bottom ? end : (lastGap ?? end) };
  }
  const index = Number(card.dataset.todoIndex);
  const r = card.getBoundingClientRect();
  return { status, gap: y < r.top + r.height / 2 ? index : index + 1 };
}

/**
 * `onDrop` gets the card, its place in Todo when the drag began (-1 elsewhere) and the target.
 * `board` goes on the element around the columns.
 */
export function useBoardDrag(
  onDrop: (entry: TaskEntry, from: number, target: DropTarget | null) => void,
) {
  const board = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const lastGap = useRef<number | null>(null);
  const targetAt = (e: PointerEvent) =>
    dropTargetAt(board.current, e.clientX, e.clientY, lastGap.current);

  const { begin, suppressClick } = usePointerDrag<{ entry: TaskEntry; from: number }>({
    onStart: (d) => setDragging(d.entry.id),
    onMove: (_d, e) => {
      const t = targetAt(e);
      if (t?.gap != null) lastGap.current = t.gap;
      setTarget(t);
    },
    onDrop: (d, e) => onDrop(d.entry, d.from, targetAt(e)),
    onEnd: () => {
      lastGap.current = null;
      setDragging(null);
      setTarget(null);
    },
  });
  return { board, dragging, target, begin, suppressClick };
}
