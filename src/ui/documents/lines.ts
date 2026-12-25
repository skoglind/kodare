// A line ends at `\r\n`, a lone `\r` or `\n`, as in CodeMirror, markdown-it and the backend's
// search. A scroll position is the 0-based first visible line, so it means the same in every mode.

export function lineOf(text: string, pos: number): number {
  let line = 0;
  const end = Math.min(pos, text.length);
  for (let i = 0; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c === 10) line++;
    else if (c === 13) {
      line++;
      if (text.charCodeAt(i + 1) === 10) i++;
    }
  }
  return line;
}

/** The text's end when there are fewer lines. */
export function startOfLine(text: string, line: number): number {
  let n = 0;
  for (let i = 0; i < text.length && n < line; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
    if (c === 10 || c === 13) {
      n++;
      if (n === line) return i + 1;
    }
  }
  return line <= 0 ? 0 : text.length;
}

export function lineText(text: string, line: number): string {
  const start = startOfLine(text, line);
  let end = start;
  while (end < text.length && text.charCodeAt(end) !== 10 && text.charCodeAt(end) !== 13) end++;
  return text.slice(start, end);
}
