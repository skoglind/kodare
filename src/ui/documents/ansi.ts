// `.log` files are shown without ANSI escape sequences (REQ-DOC-11, AC-M3-25): colours and cursor control (CSI, also
// the 8-bit form), titles and hyperlinks (OSC, ended by BEL or ESC \), the other ESC sequences, and leftover control
// characters except tab, line feed and carriage return.

const SEQUENCES = new RegExp(
  [
    // OSC … BEL | ESC \ (also unterminated, to the end of the line)
    String.raw`(?:\x1b\]|\x9d)[^\x07\x1b\n]*(?:\x07|\x1b\\)?`,
    // DCS / SOS / PM / APC … ESC \
    String.raw`(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x1b\n]*(?:\x1b\\)?`,
    // CSI parameters intermediates final
    String.raw`(?:\x1b\[|\x9b)[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]`,
    // ESC with intermediates and a final byte (charset selection, keypad modes, …)
    String.raw`\x1b[\x20-\x2f]*[\x30-\x7e]`,
  ].join("|"),
  "g",
);
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

export function stripAnsi(text: string): string {
  return text.replace(SEQUENCES, "").replace(CONTROLS, "");
}

/** Whether a file is shown as a log (by name). */
export const isLog = (name: string): boolean => /\.log(\.\d+)?$/i.test(name);

/**
 * Where column `col` of a raw log line lands in its View line (a search hit's range, F-T-M3-10-05). Line breaks,
 * including the lone carriage returns of progress bars, are kept, so line N of the View is line N of the file as
 * CodeMirror and the search count it (F-M3-Q-01; this replaces the progress-line collapsing of F-T-M3-10-08).
 */
export function viewColumn(rawLine: string, col: number): number {
  return stripAnsi(rawLine.slice(0, col)).length;
}
