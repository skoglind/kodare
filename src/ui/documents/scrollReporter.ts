// Reporting a view's scroll position (the first visible line, lines.ts) to the documents store, the same way in every
// view (F-M3-Q-05): measured while scrolling (at most every 50 ms, and once more when it stops — not in animation
// frames, which pause in a hidden window), reported 150 ms after scrolling stops, and a report still waiting when the
// view goes is sent then without measuring a view that may be detached (a quick tab switch must not lose it).

const MEASURE_EVERY_MS = 50;
const REPORT_DELAY_MS = 150;

export interface ScrollReporter {
  /** Call on every scroll event. */
  onScroll(): void;
  /** Call when the view goes: sends a waiting report. */
  dispose(): void;
}

/**
 * `measure` returns the first visible line, or null when it cannot tell (not laid out); `report` receives it. Both are
 * read when called, so they may close over the latest props.
 */
export function scrollReporter(
  measure: () => number | null,
  report: (line: number) => void,
  initial = 0,
): ScrollReporter {
  let line = initial;
  let measuredAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const take = () => {
    measuredAt = Date.now();
    const measured = measure();
    if (measured !== null) line = measured;
  };
  const send = () => {
    timer = undefined;
    report(line);
  };
  return {
    onScroll() {
      if (Date.now() - measuredAt > MEASURE_EVERY_MS) take();
      clearTimeout(timer);
      timer = setTimeout(() => {
        take();
        send();
      }, REPORT_DELAY_MS);
    },
    dispose() {
      if (timer === undefined) return;
      clearTimeout(timer);
      send();
    },
  };
}
