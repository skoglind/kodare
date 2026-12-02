// Test kit (F-M13-Q-01): edit every block of a document once and check that only that block's source changed and
// that the result reads back as the edited document.
import { EditorState } from "prosemirror-state";
import { parseSource, serializeDoc } from "./model";

/** For each modelled top-level block: insert a character at the start of its first text block, and (separately)
 * delete that text block's first character. Returns a description of every edit that changed other blocks' source
 * or does not read back as the edited document; empty when all is well. */
export function touchEveryBlock(src: string): string[] {
  const parsed = parseSource(src);
  const { doc } = parsed;
  const pieces: string[] = [];
  doc.forEach((n) => {
    const o = parsed.originals.get(n.attrs.bid as string)!;
    pieces.push(o.own + o.gap);
  });
  // The unedited blocks around block i are slices of the whole (cheap in V8) instead of joins per block: a file of
  // 700 blocks joined them 1 400 times (T-INV-70).
  const whole = pieces.join("");
  const ends: number[] = [];
  pieces.reduce((end, p) => (ends.push(end + p.length), end + p.length), 0);
  const problems: string[] = [];
  doc.forEach((block, offset, i) => {
    let pos = -1;
    let size = 0;
    doc.nodesBetween(offset, offset + block.nodeSize, (c, p) => {
      if (pos < 0 && c.isTextblock) {
        pos = p + 1;
        size = c.content.size;
      }
      return pos < 0;
    });
    if (pos < 0) return;
    const before = parsed.prefix + whole.slice(0, i === 0 ? 0 : ends[i - 1]);
    const after = whole.slice(ends[i]);
    const edits = [EditorState.create({ doc }).tr.insertText("X", pos)];
    if (size > 0) edits.push(EditorState.create({ doc }).tr.delete(pos, pos + 1));
    for (const tr of edits) {
      const out = serializeDoc(tr.doc, parsed);
      const what = `block ${i} (${block.type.name}, line ${String(block.attrs.line)})`;
      if (!out.startsWith(before) || !out.endsWith(after)) {
        problems.push(`${what}: other blocks changed: ${JSON.stringify(out.slice(0, 400))}`);
        continue;
      }
      // The edited block's new source read alone (the whole document again would be slow for large files).
      const again = parseSource(out.slice(before.length, out.length - after.length)).doc;
      const edited = tr.doc.child(i);
      // Whitespace aside: a deleted first letter leaves a leading space Markdown does not keep.
      const text = (s: string) => s.replace(/\s+/g, "");
      const same =
        again.childCount === 1 &&
        again.child(0).type === edited.type &&
        text(again.child(0).textContent) === text(edited.textContent);
      if (!same)
        problems.push(
          `${what}: does not read back: ${JSON.stringify(out.slice(before.length, out.length - after.length))}`,
        );
    }
  });
  return problems;
}
