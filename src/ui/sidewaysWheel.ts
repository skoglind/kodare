/** A `ref`. A mouse has no horizontal wheel: up and down move a row of tabs sideways. */
export function sidewaysWheel(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return;
  const onWheel = (e: WheelEvent) => {
    if (e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    if (el.scrollWidth <= el.clientWidth) return;
    el.scrollLeft += e.deltaY;
    e.preventDefault();
  };
  // Not passive: the page itself must not scroll.
  el.addEventListener("wheel", onWheel, { passive: false });
  return () => el.removeEventListener("wheel", onWheel);
}
