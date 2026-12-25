// Outside the tree there is no target (the drop is discarded). Positions arrive in CSS pixels: the
// backend converts from physical ones.
import { parentOf } from "../../state/explorer";

export function dropFolderAt(el: Element | null, tree: Element | null): string | null {
  if (!el || !tree || !tree.contains(el)) return null;
  const row = el.closest<HTMLElement>("[data-path]");
  if (!row || !tree.contains(row)) return "";
  const path = row.dataset.path ?? "";
  const usableDir = row.dataset.kind === "dir" && row.getAttribute("aria-disabled") !== "true";
  return usableDir ? path : parentOf(path);
}
