import { useEffect, useState, type RefObject } from "react";

/** False in a project that is not the one shown: its views stay, hidden. */
export function useOnScreen(el: RefObject<HTMLElement | null>): boolean {
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (!el.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => setOn(entries.at(-1)!.isIntersecting));
    observer.observe(el.current);
    return () => observer.disconnect();
  }, [el]);
  return on;
}
