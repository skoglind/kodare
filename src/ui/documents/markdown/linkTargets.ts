import { classifyLink } from "../../../state/links";
import { shownPath } from "../../../state/wirePath";
import { visible } from "../../../text/visible";

/** Under the pointer a link shows where it leads, never what its author wrote as its `title`. Before `linkItems`. */
export function showTargets(body: HTMLElement, docPath: string | null) {
  for (const a of body.querySelectorAll("a")) {
    for (const el of a.querySelectorAll("[title]:not(.md-hidden-char)"))
      el.removeAttribute("title");
    const back = a.classList.contains("footnote-backref");
    const target = classifyLink(docPath, a.getAttribute("href") ?? "");
    if (target.kind === "external") a.title = visible(target.url);
    else if (target.kind === "file") a.title = shownPath(target.path);
    else if (back) a.title = "Back to the reference";
    else a.removeAttribute("title");
  }
}
