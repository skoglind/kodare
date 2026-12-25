// The statusbar in a narrow window: fields are dropped whole, in a set order, until the rest fits. An element carries
// its key in `data-fit`; a dropped one gets `data-dropped`. The version's spacer on the left (`data-fit-mirror`) is
// as wide as the version, so the version counts twice.

/** First to go first. Keys not listed stay. */
const DROP_ORDER = ["build", "clock", "computer", "usage"] as const;
type DropKey = (typeof DROP_ORDER)[number];

/** A key without a width, or 0, is not there and not counted. */
function fieldsToDrop(
  available: number,
  widths: Readonly<Partial<Record<string, number>>>,
): DropKey[] {
  let total = Object.values(widths).reduce<number>((sum, w) => sum + (w ?? 0), 0);
  const dropped: DropKey[] = [];
  for (const key of DROP_ORDER) {
    if (total <= available) break;
    const w = widths[key] ?? 0;
    if (w <= 0) continue;
    total -= w;
    dropped.push(key);
  }
  return dropped;
}

/**
 * An element that grows into the bar's free space (the version, `flex: 1`) is as wide as that space, so it is
 * measured by its `[data-fit-content]` child plus its own padding and borders.
 */
const naturalWidth = (el: HTMLElement): number => {
  const borders = el.offsetWidth - el.clientWidth;
  const content = el.querySelector<HTMLElement>("[data-fit-content]");
  if (!content) return el.scrollWidth + borders;
  const style = getComputedStyle(el);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return content.offsetWidth + padding + borders;
};

/** Synchronous (before the next paint). Does nothing while the bar has no width. */
export function fitStatusbar(bar: HTMLElement): void {
  const elements = Array.from(bar.querySelectorAll<HTMLElement>("[data-fit]"));
  for (const el of elements) el.removeAttribute("data-dropped");
  const style = getComputedStyle(bar);
  const available =
    bar.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  if (!(available > 0)) return;
  const widths: Record<string, number> = {};
  for (const el of elements) {
    if (el.hasAttribute("data-fit-mirror")) continue;
    const key = el.dataset.fit ?? "keep";
    widths[key] = (widths[key] ?? 0) + naturalWidth(el) * (key === "build" ? 2 : 1);
  }
  const drop = new Set<string>(fieldsToDrop(available, widths));
  for (const el of elements)
    if (drop.has(el.dataset.fit ?? "")) el.setAttribute("data-dropped", "");
}
