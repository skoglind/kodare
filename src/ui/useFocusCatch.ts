import { useEffect, type RefObject } from "react";

/** For what is read and not used. It is focusable only while it has the focus: see `viewFocus.tsx`. */
export function focusToRead(el: HTMLElement): void {
  if (!el.hasAttribute("tabindex")) {
    el.tabIndex = -1;
    el.addEventListener("blur", () => el.removeAttribute("tabindex"), { once: true });
  }
  el.focus();
}

export const nothingFocused = (): boolean =>
  document.activeElement === null || document.activeElement === document.body;

const inModal = (el: Element): Element | null => el.closest('[aria-modal="true"]');

/**
 * The control inside `box` that had the focus is gone or hidden, and nothing else has it: `to` gets it. A dialog that
 * closes gives the focus back itself: first when that found nothing.
 */
export function useFocusCatch(box: RefObject<HTMLElement | null>, to: () => HTMLElement | null) {
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let last: Element | null = null;
    let inDialog = false;
    const onFocusIn = (e: FocusEvent) => {
      last = e.target instanceof Element && el.contains(e.target) ? e.target : null;
      inDialog = last !== null && inModal(last) !== inModal(el);
    };
    const place = () => {
      const heading = el.isConnected && nothingFocused() ? to() : null;
      if (heading) focusToRead(heading);
    };
    // Pressed elsewhere, also where nothing takes the focus.
    const onPress = (e: PointerEvent) => {
      if (last && !(e.target instanceof Node && last.contains(e.target))) last = null;
    };
    const observer = new MutationObserver(() => {
      if (!last || (last.isConnected && !last.closest("[hidden]"))) return;
      const lost = nothingFocused() || document.activeElement === last;
      last = null;
      if (!lost) return;
      if (inDialog) return void setTimeout(() => setTimeout(() => setTimeout(place, 0), 0), 0);
      const heading = to();
      if (heading) focusToRead(heading);
    });
    observer.observe(el, { childList: true, subtree: true, attributeFilter: ["hidden"] });
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPress, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPress, true);
    };
    // `to` reads the page when it is called.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box]);
}
