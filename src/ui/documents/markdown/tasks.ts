// Task-list checkboxes in the Markdown preview: a click toggles `[ ]` / `[x]` on the item's source line
// (the line markdown-it reports for the list item, 0-based). The text is changed like an edit: the document becomes
// unsaved and Ctrl+S saves it.

/** A task item's marker on one line: the list bullet or number, then `[ ]`, `[x]` or `[X]`. */
const TASK = /^(\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\]/;

/** `text` with the task on `line` toggled; null when that line holds no task marker. */
export function toggleTask(text: string, line: number): string | null {
  let start = 0;
  for (let i = 0; i < line; i++) {
    const next = text.indexOf("\n", start);
    if (next < 0) return null;
    start = next + 1;
  }
  const end = text.indexOf("\n", start);
  const content = text.slice(start, end < 0 ? text.length : end);
  const m = TASK.exec(content);
  if (!m) return null;
  const at = start + m[1]!.length + 1;
  const mark = m[2] === " " ? "x" : " ";
  return text.slice(0, at) + mark + text.slice(at + 1);
}
