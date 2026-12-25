// Rows have a fixed height and columns fixed widths, so a large or wide file never blocks the UI.
import { memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { CSV_MAX_COLUMNS, CSV_MAX_ROWS, parseCsv } from "./csv";
import { ROW_HEIGHT, useRowWindow } from "../common/useRowWindow";
import { lineOf, startOfLine } from "./lines";
import { scrollReporter } from "./scrollReporter";

/** px; must match `.documents__table td` in documents.css. */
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

interface CsvTableProps {
  name: string;
  text: string;
  /** 0-based line, restored on mount. */
  scrollTop: number;
  onScroll(line: number): void;
  delimiter: string;
}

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
  // In characters (fixed layout: nothing is re-measured).
  const widths = useMemo(() => {
    const w = Array.from({ length: columns }, () => 4);
    for (const r of table.rows.slice(0, 200)) {
      r.forEach((c, i) => (w[i] = Math.max(w[i]!, Math.min(40, oneLine(c).length))));
    }
    return w;
  }, [table, columns]);

  const scroller = useRef<HTMLDivElement>(null);
  const { first, last, measure } = useRowWindow(scroller, ROW_HEIGHT, body.length, OVERSCAN);
  // The body row of the record holding that line (the header is record 0).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || scrollTop <= 0) return;
    const row = Math.max(0, recordAt(table.starts, startOfLine(text, scrollTop)) - 1);
    el.scrollTop = row * ROW_HEIGHT;
    measure();
    // Once on mount: later scrolling is the user's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const reporter = useMemo(
    () =>
      scrollReporter(
        () => {
          const el = scroller.current;
          if (!el) return null;
          const { starts, text: current } = latest.current;
          if (el.scrollTop <= 0) return 0;
          const row = Math.floor(el.scrollTop / ROW_HEIGHT);
          return lineOf(current, starts[Math.min(starts.length - 1, row + 1)] ?? 0);
        },
        (line) => latest.current.onScroll(line),
        scrollTop,
      ),
    // Built once, so its timer is not lost: it reads the latest props through `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => () => reporter.dispose(), [reporter]);

  if (table.rows.length === 0) return <p className="documents__note">Empty file</p>;
  const cells = (row: string[]) => Array.from({ length: columns }, (_, i) => row[i] ?? "");
  const capped = [
    table.truncated && `the first ${CSV_MAX_ROWS.toLocaleString("en-US")} rows`,
    table.widerThanShown && `the first ${CSV_MAX_COLUMNS} columns`,
  ].filter(Boolean);

  return (
    <div className="documents__csv">
      {capped.length > 0 && (
        <p className="documents__notice" role="status">
          Showing {capped.join(" and ")}
        </p>
      )}
      <div
        ref={scroller}
        className="documents__table"
        data-view-place="keys"
        role="region"
        aria-label={`Table of ${name}`}
        tabIndex={0}
        onScroll={() => {
          measure();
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
              <tr role="none" aria-hidden="true" style={{ height: first * ROW_HEIGHT }} />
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
                style={{ height: (body.length - last) * ROW_HEIGHT }}
              />
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Re-rendered only for a new text: the scroll props are read once or through a ref. */
export const CsvTable = memo(
  CsvTableView,
  (a, b) => a.name === b.name && a.text === b.text && a.delimiter === b.delimiter,
);
