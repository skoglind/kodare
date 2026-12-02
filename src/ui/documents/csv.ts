// CSV for the table view (REQ-DOC-09, AC-M3-24): RFC 4180 — fields separated by a delimiter, records by CRLF or LF
// (a lone CR too), quoted fields with `""` for a quote and embedded delimiters and line breaks. Lenient where the RFC
// is strict: a quote inside an unquoted field is kept as text, text after a closing quote is appended, an unclosed
// quote runs to the end; blank lines are not records (F-T-M3-10-06). Parsing stops after `maxRows` records and keeps
// at most `maxColumns` fields per record, so a large or very wide file costs only what is shown (F-T-M3-10-03).

export interface CsvTable {
  rows: string[][];
  /** Where each record of `rows` starts in the text (a document position, for the scroll position). */
  starts: number[];
  /** More records follow the ones in `rows`. */
  truncated: boolean;
  /** Some record had more fields than `maxColumns`. */
  widerThanShown: boolean;
}

/** Data rows shown in the table view, below the header (AC-M3-24, F-T-M3-10-07). */
export const CSV_MAX_ROWS = 5000;
/** Columns shown in the table view. */
export const CSV_MAX_COLUMNS = 200;

/** The delimiter a file name suggests: tab for `.tsv` / `.tab`, otherwise a comma. */
export const delimiterOf = (name: string): string => (/\.(tsv|tab)$/i.test(name) ? "\t" : ",");

/** The delimiters the table view knows, in the order it offers them (T-INV-67, DOC-22). */
export const CSV_DELIMITERS = [
  { delimiter: ",", label: "Comma" },
  { delimiter: ";", label: "Semicolon" },
  { delimiter: "\t", label: "Tab" },
  { delimiter: "|", label: "Pipe" },
] as const;

/** Records the delimiter is chosen from: enough to see a pattern, cheap on any file. */
const SNIFF_RECORDS = 50;
/** Characters the delimiter is chosen from. */
const SNIFF_CHARS = 64 * 1024;

/**
 * The delimiter of a CSV file, from its first records (T-INV-67, DOC-22): `,` `;` tab or `|`, quote-aware (a delimiter
 * inside a quoted field does not count). Each candidate splits the sample into records; the one that gives the most
 * records with the same number of fields (more than one) wins — a `;` file whose numbers have decimal commas, as
 * Excel writes it in most European locales, splits evenly by `;` only. A tie, or a single column, keeps what the
 * file name suggests (`delimiterOf`), then the order of `CSV_DELIMITERS`.
 */
export function sniffDelimiter(text: string, name: string): string {
  const suggested = delimiterOf(name);
  let sample = text.length > SNIFF_CHARS ? text.slice(0, SNIFF_CHARS) : text;
  // A sample cut inside a record would count its last record short.
  if (sample.length < text.length) {
    const end = Math.max(sample.lastIndexOf("\n"), sample.lastIndexOf("\r"));
    if (end > 0) sample = sample.slice(0, end);
  }
  const order = [
    suggested,
    ...CSV_DELIMITERS.map((d) => d.delimiter).filter((d) => d !== suggested),
  ];
  let best = suggested;
  let bestScore = 0;
  for (const delimiter of order) {
    if (!sample.includes(delimiter)) continue;
    const { rows } = parseCsv(sample, delimiter, SNIFF_RECORDS, CSV_MAX_COLUMNS);
    // The most common field count above one, and how many records have it.
    const counts = new Map<number, number>();
    for (const r of rows) if (r.length > 1) counts.set(r.length, (counts.get(r.length) ?? 0) + 1);
    let score = 0;
    for (const n of counts.values()) score = Math.max(score, n);
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}

export function parseCsv(
  text: string,
  delimiter = ",",
  maxRows = CSV_MAX_ROWS + 1,
  maxColumns = CSV_MAX_COLUMNS,
): CsvTable {
  const rows: string[][] = [];
  const starts: number[] = [];
  let recordStart = -1;
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let widerThanShown = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; // a UTF-8 byte order mark is not data
  const n = text.length;
  const endField = () => {
    if (row.length < maxColumns) row.push(field);
    else widerThanShown = true;
    field = "";
    quoted = false;
  };
  const endRecord = () => {
    const blank = row.length === 0 && field === "" && !quoted;
    endField();
    if (!blank) {
      rows.push(row);
      starts.push(recordStart);
    }
    row = [];
    recordStart = -1;
  };
  while (i < n) {
    const c = text[i]!;
    if (recordStart < 0) recordStart = i;
    if (c === '"' && field === "" && !quoted) {
      // A quoted field: up to the closing quote; `""` is one quote.
      quoted = true;
      i++;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) {
          field += text.slice(i);
          i = n;
          break;
        }
        field += text.slice(i, q);
        if (text[q + 1] === '"') {
          field += '"';
          i = q + 2;
        } else {
          i = q + 1;
          break;
        }
      }
    } else if (c === delimiter) {
      endField();
      i++;
    } else if (c === "\r" || c === "\n") {
      endRecord();
      i += c === "\r" && text[i + 1] === "\n" ? 2 : 1;
      if (rows.length === maxRows) {
        // More records follow unless only line breaks are left.
        return { rows, starts, truncated: hasData(text, i), widerThanShown };
      }
    } else {
      field += c;
      i++;
    }
  }
  if (field !== "" || quoted || row.length > 0) endRecord();
  return { rows, starts, truncated: false, widerThanShown };
}

/** Whether anything but line breaks follows position `from`. */
function hasData(text: string, from: number): boolean {
  for (let i = from; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c !== 10 && c !== 13) return true;
  }
  return false;
}
