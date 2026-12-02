// The statusbar in a narrow window (T-INV-51, WB-32): instead of clipping both ends, fields are dropped whole in a set
// order — Kodare's version first, then the clock, the usage and the Claude sessions — until the rest fits. The Git
// field and "Claude: asking in …" are never dropped; when even they do not fit, they shorten with an ellipsis (CSS).
// Each element carries `data-fit` with its key; a dropped one gets `data-dropped` (hidden by CSS). The version's
// spacer on the left (`data-fit-mirror`) is as wide as the version, so the version counts twice. The version is
// measured by its text (`data-fit-content`), not by the free space it grows into.

/** The drop order: first to go first. Keys not listed (`keep`) stay. */
export const DROP_ORDER = ["build", "clock", "usage", "agents"] as const;
export type DropKey = (typeof DROP_ORDER)[number];

/**
 * The fields to drop so that the widths fit in `available` pixels: the total of every key's width, less the
 * droppable ones in `DROP_ORDER` until it fits (a key without a width, or 0, is not there and not counted).
 */
export function fieldsToDrop(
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
 * An element's whole width without shrinking: its content (scrollWidth, with padding) and its borders. An element
 * that grows into the bar's free space (the version, `flex: 1`) is as wide as that space, so its width is measured
 * from its `[data-fit-content]` child instead — the text — plus its own padding and borders (TASK-000048: measured
 * as grown, the version and its mirror took the whole free space and were dropped in every window).
 */
const naturalWidth = (el: HTMLElement): number => {
  const borders = el.offsetWidth - el.clientWidth;
  const content = el.querySelector<HTMLElement>("[data-fit-content]");
  if (!content) return el.scrollWidth + borders;
  const style = getComputedStyle(el);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return content.offsetWidth + padding + borders;
};

/**
 * Shows every field of `bar`, measures, and drops what does not fit. Synchronous (before the next paint). Does
 * nothing while the bar has no width (hidden, or a test without layout).
 */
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
