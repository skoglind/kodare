import { namedParts } from "../../../text/itemRefs";
import type { ItemLinks } from "../../common/ItemLink";

/** Already a link, code as it is written, or a diagram. */
const SKIPPED = "a, pre, svg";

/** Only text nodes are split, so nothing in the text can become markup. */
export function linkItems(body: HTMLElement, items: ItemLinks) {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const node of texts) {
    if (node.parentElement?.closest(SKIPPED)) continue;
    const parts = namedParts(node.data);
    if (parts.every((p) => p.kind === "text" || !items.can(p.text))) continue;
    node.replaceWith(
      ...parts.map((p) => {
        if (p.kind === "text" || !items.can(p.text)) return p.text;
        const a = document.createElement("a");
        a.href = "#";
        a.dataset.item = p.text;
        const title = items.title(p.text);
        a.title = title ? `Open ${p.text} · ${title}` : `Open ${p.text}`;
        a.textContent = p.text;
        return a;
      }),
    );
  }
}
