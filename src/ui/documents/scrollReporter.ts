// Not in animation frames, which pause in a hidden window. A report still waiting when the view
// goes is sent then, without measuring a view that may be detached.
import { monotonic } from "../../text/when";

const MEASURE_EVERY_MS = 50;
const REPORT_DELAY_MS = 150;

interface ScrollReporter {
  onScroll(): void;
  dispose(): void;
}

/**
 * `measure`: null when it cannot tell (not laid out). Both are read when called, so they may close
 * over the latest props.
 */
export function scrollReporter(
  measure: () => number | null,
  report: (line: number) => void,
  initial = 0,
): ScrollReporter {
  let line = initial;
  let measuredAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const take = () => {
    measuredAt = monotonic();
    const measured = measure();
    if (measured !== null) line = measured;
  };
  const send = () => {
    timer = undefined;
    report(line);
  };
  return {
    onScroll() {
      if (monotonic() - measuredAt > MEASURE_EVERY_MS) take();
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
