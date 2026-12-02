// The CSV table view (REQ-DOC-09, AC-M3-24, AC-M3-44): the first record as the header, at most 5 000 rows and 200
// columns with a notice when the file has more, no line numbers. Parsing stops at the caps (csv.ts); rows are
// virtualised with a fixed height and columns have fixed widths, so a large or wide file never blocks the UI
// (F-T-M3-10-03). A cell shows one line (line breaks as ⏎); its full value is its tooltip (F-T-M3-10-09). The delimiter
// is found in the file (csv.ts `sniffDelimiter`); the document's bar names it and offers the others (T-INV-67, DOC-22).
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CSV_MAX_COLUMNS, CSV_MAX_ROWS, parseCsv } from "./csv";
import { lineOf, startOfLine } from "./lines";
import { scrollReporter } from "./scrollReporter";

/** Row height in px; must match `.documents__table td` in shell.css. */
export const CSV_ROW_HEIGHT = 22;
const OVERSCAN = 30;
/** Characters a cell shows and its tooltip holds. */
const CELL_SHOWN = 300;
const CELL_TITLE = 2000;

const oneLine = (s: string) =>
  (s.length > CELL_SHOWN ? s.slice(0, CELL_SHOWN) + "…" : s).replace(/\r\n|\r|\n/g, " ⏎ ");

function Cell({ as: Tag, value }: { as: "th" | "td"; value: string }) {
  const long = value.length > 40 || /[\r\n]/.test(value);
  return (
    <Tag
      scope={Tag === "th" ? "col" : undefined}
      title={long ? value.slice(0, CELL_TITLE) : undefined}
    >
      {oneLine(value)}
    </Tag>
  );
}

export interface CsvTableProps {
  name: string;
  text: string;
  /** The first visible line (of the first visible row), 0-based; restored on mount (AC-M3-27, F-M3-Q-01). */
  scrollTop: number;
  onScroll(line: number): void;
  /** The field delimiter (found in the file, or chosen for the tab). */
  delimiter: string;
}

/** The last record starting at or before `position`. */
function recordAt(starts: number[], position: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= position) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function CsvTableView({ name, text, scrollTop, onScroll, delimiter }: CsvTableProps) {
  const table = useMemo(() => parseCsv(text, delimiter), [delimiter, text]);
  const latest = useRef({ onScroll, starts: table.starts, text });
  latest.current = { onScroll, starts: table.starts, text };
  const [header = [], ...body] = table.rows;
  const columns = useMemo(() => {
    let n = 0;
    for (const r of table.rows) n = Math.max(n, r.length);
    return n;
  }, [table]);
  // Column widths from the header and the first rows, in characters (fixed layout: nothing is re-measured).
  const widths = useMemo(() => {
    const w = Array.from({ length: columns }, () => 4);
    for (const r of table.rows.slice(0, 200)) {
      r.forEach((c, i) => (w[i] = Math.max(w[i]!, Math.min(40, oneLine(c).length))));
    }
    return w;
  }, [table, columns]);

  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  // Back to the saved first visible line: the body row of the record holding it (the header is record 0).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || scrollTop <= 0) return;
    const row = Math.max(0, recordAt(table.starts, startOfLine(text, scrollTop)) - 1);
    el.scrollTop = row * CSV_ROW_HEIGHT;
    setView({ top: el.scrollTop, height: el.clientHeight });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The line of the first visible row, reported a moment after scrolling stops (scrollReporter.ts).
  const reporter = useMemo(
    () =>
      scrollReporter(
        () => {
          const el = scroller.current;
          if (!el) return null;
          const { starts, text: current } = latest.current;
          if (el.scrollTop <= 0) return 0;
          const row = Math.floor(el.scrollTop / CSV_ROW_HEIGHT);
          return lineOf(current, starts[Math.min(starts.length - 1, row + 1)] ?? 0);
        },
        (line) => latest.current.onScroll(line),
        scrollTop,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => () => reporter.dispose(), [reporter]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  if (table.rows.length === 0) return <p className="documents__note">{name} is empty.</p>;
  // Without a measured height (not laid out yet, tests) every row is rendered.
  const [first, last] =
    view.height > 0
      ? [
          Math.max(0, Math.floor(view.top / CSV_ROW_HEIGHT) - OVERSCAN),
          Math.min(body.length, Math.ceil((view.top + view.height) / CSV_ROW_HEIGHT) + OVERSCAN),
        ]
      : [0, body.length];
  const cells = (row: string[]) => Array.from({ length: columns }, (_, i) => row[i] ?? "");
  const capped = [
    table.truncated && `the first ${CSV_MAX_ROWS.toLocaleString("en-US")} rows`,
    table.widerThanShown && `the first ${CSV_MAX_COLUMNS} columns`,
  ].filter(Boolean);

  return (
    <div className="documents__csv">
      {capped.length > 0 && (
        <p className="documents__notice" role="status">
          Showing {capped.join(" and ")}. Use Edit for the whole file.
        </p>
      )}
      <div
        ref={scroller}
        className="documents__table"
        role="region"
        aria-label={`Table of ${name}`}
        tabIndex={0}
        onScroll={(e) => {
          setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight });
          reporter.onScroll();
        }}
      >
        <table aria-rowcount={body.length + 1}>
          <colgroup>
            {widths.map((w, i) => (
              <col key={i} style={{ width: `${w + 2}ch` }} />
            ))}
          </colgroup>
          <thead>
            <tr aria-rowindex={1}>
              {cells(header).map((c, i) => (
                <Cell key={i} as="th" value={c} />
              ))}
            </tr>
          </thead>
          <tbody>
            {first > 0 && (
              <tr role="none" aria-hidden="true" style={{ height: first * CSV_ROW_HEIGHT }} />
            )}
            {body.slice(first, last).map((row, r) => (
              <tr key={first + r} aria-rowindex={first + r + 2}>
                {cells(row).map((c, i) => (
                  <Cell key={i} as="td" value={c} />
                ))}
              </tr>
            ))}
            {last < body.length && (
              <tr
                role="none"
                aria-hidden="true"
                style={{ height: (body.length - last) * CSV_ROW_HEIGHT }}
              />
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Re-rendered only for a new text (the scroll props are read once / through a ref). */
export const CsvTable = memo(
  CsvTableView,
  (a, b) => a.name === b.name && a.text === b.text && a.delimiter === b.delimiter,
);
