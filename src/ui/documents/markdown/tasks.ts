import { lineText, startOfLine } from "../lines";

const TASK = /^(\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\]/;

/** `line` is 0-based; null when it holds no task marker. */
export function toggleTask(text: string, line: number): string | null {
  const start = startOfLine(text, line);
  const m = TASK.exec(lineText(text, line));
  if (!m) return null;
  const at = start + m[1]!.length + 1;
  const mark = m[2] === " " ? "x" : " ";
  return text.slice(0, at) + mark + text.slice(at + 1);
}
