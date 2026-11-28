import { useCallback, useLayoutEffect, useState } from "react";

export interface Size {
  width: number;
  height: number;
}

/**
 * Tracks an element's size. Starts at 0×0 until first measured. A 0×0 measurement (element hidden with
 * `display: none`, e.g. an inactive project) is ignored, so the last real size is kept while hidden.
 * Changing `remeasureKey` (e.g. when the element is shown again) re-measures synchronously before paint.
 */
export function useElementSize<T extends HTMLElement>(
  remeasureKey?: unknown,
): [(el: T | null) => void, Size] {
  const [element, setElement] = useState<T | null>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const ref = useCallback((el: T | null) => setElement(el), []);

  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const r = element.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      setSize((s) =>
        s.width === r.width && s.height === r.height ? s : { width: r.width, height: r.height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, remeasureKey]);

  return [ref, size];
}
