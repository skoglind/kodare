/** What can draw other parts again: nested, a few lines become millions of shapes. */
const DRAWN_AGAIN = /<(?:[\w-]+:)?(?:use|filter|pattern|mask|image|foreignObject)\b/gi;
/** However they are nested, this many give no more than some ten thousand. */
const MOST = 30;

/** Whether an SVG could keep the window, and the terminals in it, busy for minutes. */
export function isHeavySvg(text: string): boolean {
  return (text.match(DRAWN_AGAIN)?.length ?? 0) > MOST;
}
