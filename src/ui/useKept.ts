// A panel's own state that comes back after a restart (state/keptView.ts), and after its panel was
// hidden.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { isAmount, keep, readKept, type Check } from "../state/keptView";

/** `useState`, kept. The initial value is not saved. The project of a mounted component is fixed. */
export function useKept<T extends string | number | boolean | null>(
  projectId: string,
  key: string,
  check: Check<T>,
  initial: T,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => readKept(projectId, key, check) ?? initial);
  useEffect(() => {
    keep(projectId, key, value === initial ? null : value);
  }, [projectId, key, value, initial]);
  return [value, setValue];
}

/** Rows that have not come by then, counted from when the list is shown, are not waited for. */
const WAIT_MS = 10_000;

/**
 * Follows the scroll position of `root`, or of the element `find` gives in it. Its rows may come
 * later: `wanted` is set as soon as they reach it, unless the user has acted by then. Set in the
 * same frame as the rows, so nothing jumps.
 */
export function followScroll(
  root: HTMLElement,
  wanted: number,
  write: (top: number) => void,
  find: () => HTMLElement | null = () => root,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    wanted = 0;
    clearTimeout(timer);
    rows.disconnect();
    size.disconnect();
  };
  const apply = () => {
    const el = find();
    if (!el || el.clientHeight === 0) return;
    timer ??= setTimeout(settle, WAIT_MS);
    el.scrollTop = wanted;
    if (el.scrollTop >= Math.floor(wanted)) settle();
  };
  const rows = new MutationObserver(apply);
  // A hidden project has no size until it is shown.
  const size = new ResizeObserver(apply);
  const onScroll = (e: Event) => {
    const el = find();
    if (wanted === 0 && el && e.target === el) write(Math.round(el.scrollTop));
  };
  if (wanted > 0) {
    rows.observe(root, { childList: true, subtree: true });
    size.observe(root);
    apply();
  }
  root.addEventListener("scroll", onScroll, { passive: true, capture: true });
  const acts = ["wheel", "pointerdown", "keydown"] as const;
  for (const act of acts) root.addEventListener(act, settle, { passive: true });
  return () => {
    settle();
    root.removeEventListener("scroll", onScroll, { capture: true });
    for (const act of acts) root.removeEventListener(act, settle);
  };
}

export function useKeptScroll(
  projectId: string,
  key: string,
  ref: RefObject<HTMLElement | null>,
): void {
  const at = useRef({ projectId, key });
  useLayoutEffect(() => {
    if (!ref.current) return;
    const { projectId, key } = at.current;
    return followScroll(ref.current, readKept(projectId, key, isAmount) ?? 0, (top) =>
      keep(projectId, key, top === 0 ? null : top),
    );
  }, [ref]);
}
