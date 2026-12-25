// A box that opens at a button, fixed to the window, so no panel clips it.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";

const GAP = 4;

/** Below the button, above it when only that side has room; always inside the window. */
function placeList(
  button: { top: number; bottom: number; left: number; width: number },
  box: { width: number; height: number },
  view: { width: number; height: number },
): CSSProperties {
  const below = view.height - button.bottom - 2 * GAP;
  const above = button.top - 2 * GAP;
  const down = box.height <= below || below >= above;
  const width = Math.min(Math.max(box.width, button.width), view.width - 2 * GAP);
  const left = Math.max(GAP, button.left);
  return {
    // Held by its right edge where it would pass the window's: a scrollbar can widen it after it
    // was measured.
    ...(left + width + GAP <= view.width
      ? { left, maxWidth: view.width - left - GAP }
      : { right: GAP, maxWidth: view.width - 2 * GAP }),
    ...(down ? { top: button.bottom + GAP } : { bottom: view.height - button.top + GAP }),
    minWidth: Math.min(button.width, width),
    maxHeight: Math.max(0, down ? below : above),
  };
}

/**
 * Measured again when `content` changes. A press outside, a button scrolled out of view and a
 * resized window call `close`.
 */
export function useFloating(
  shown: boolean,
  button: RefObject<HTMLElement | null>,
  box: RefObject<HTMLElement | null>,
  close: () => void,
  content?: unknown,
): CSSProperties {
  const [place, setPlace] = useState<CSSProperties>({ left: 0, top: 0 });

  const measure = useCallback(() => {
    if (!button.current || !box.current) return;
    setPlace(
      placeList(
        button.current.getBoundingClientRect(),
        // The border is outside scrollHeight.
        { width: box.current.offsetWidth, height: box.current.scrollHeight + 2 },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [button, box]);

  useLayoutEffect(() => {
    if (shown) measure();
  }, [shown, measure, content]);

  useEffect(() => {
    if (!shown) return;
    const outside = (e: Event) => {
      const target = e.target as Node;
      if (!button.current?.contains(target) && !box.current?.contains(target)) close();
    };
    // Also without the user: the focus of the click scrolls the panel, or a widget above grows.
    const scrolled = (e: Event) => {
      const holder = e.target;
      if (!button.current || !(holder instanceof Node) || !holder.contains(button.current)) return;
      const at = button.current.getBoundingClientRect();
      const view =
        holder instanceof Element
          ? holder.getBoundingClientRect()
          : { top: 0, bottom: window.innerHeight };
      if (at.bottom < view.top || at.top > view.bottom) close();
      else measure();
    };
    window.addEventListener("mousedown", outside, true);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("mousedown", outside, true);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", close);
    };
  }, [shown, button, box, close, measure]);

  return place;
}
