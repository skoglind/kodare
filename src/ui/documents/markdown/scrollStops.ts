/** What may be wider than the page and scrolls sideways by itself. */
const WIDE = "pre, .md-mermaid";

/** A box that is wider than it shows can take the focus, so that the arrow keys scroll it; the others are no stop. */
export function scrollStops(body: HTMLElement): () => void {
  const look = () => {
    for (const box of body.querySelectorAll<HTMLElement>(WIDE)) {
      if (box.scrollWidth > box.clientWidth + 1) {
        box.tabIndex = 0;
        box.setAttribute("role", "region");
        box.setAttribute("aria-label", box.matches("pre") ? "Code" : "Diagram");
      } else if (box.tabIndex === 0) {
        for (const a of ["tabindex", "role", "aria-label"]) box.removeAttribute(a);
      }
    }
  };
  look();
  // The width of the panel, and the diagrams, which are drawn later.
  const sizes = new ResizeObserver(look);
  sizes.observe(body);
  return () => sizes.disconnect();
}
