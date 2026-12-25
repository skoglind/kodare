// Tasks, decisions and commits named in text written by people and by Claude Code.
const NAMED =
  /(?<![\w/.-])(?:(TASK-\d{6}|DEC-\d{6})(?![\w-])|((?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40})(?![\w/-]|\.\w))/g;

export type NamedPart =
  | { kind: "text"; text: string }
  | { kind: "item"; text: string }
  | { kind: "commit"; text: string };

export function namedParts(text: string): NamedPart[] {
  const parts: NamedPart[] = [];
  let at = 0;
  for (const m of text.matchAll(NAMED)) {
    if (m.index > at) parts.push({ kind: "text", text: text.slice(at, m.index) });
    parts.push({ kind: m[1] ? "item" : "commit", text: m[0] });
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push({ kind: "text", text: text.slice(at) });
  return parts;
}
