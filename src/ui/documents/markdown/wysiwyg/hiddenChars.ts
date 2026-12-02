// Hidden and bidirectional characters in the editable preview (SEC-16): the text is the document's, so the characters
// stay, but each is wrapped in an isolating span (its direction change ends there) that shows a "U+202E" badge and
// names it in a tooltip (specialChars.ts; the read-only renderings replace them with the badge).
import type { Node as PMNode } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { codeOf, describeHidden, findHidden } from "../../specialChars";

function decorations(doc: PMNode): DecorationSet {
  const found: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return true;
    for (const h of findHidden(node.text ?? ""))
      found.push(
        Decoration.inline(pos + h.at, pos + h.at + h.length, {
          class: "md-hidden-mark",
          "data-hidden": codeOf(h.code),
          title: describeHidden(h.code),
        }),
      );
    return false;
  });
  return found.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, found);
}

export const hiddenCharMarks: Plugin<DecorationSet> = new Plugin<DecorationSet>({
  state: {
    init: (_, state) => decorations(state.doc),
    apply: (tr, set) => (tr.docChanged ? decorations(tr.doc) : set),
  },
  props: {
    decorations(state): DecorationSet | undefined {
      return hiddenCharMarks.getState(state);
    },
  },
});
