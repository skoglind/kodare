// The comparison of a document with the file on disk (T-INV-65, DOC-17; D-197: the npm `diff` package): a unified
// diff of the disk version (old, "-") against the tab's text (new, "+"), as the lines DiffLines draws.
import { structuredPatch } from "diff";

/** Lines of context around each change, as Git shows them. */
const CONTEXT = 3;

/**
 * Past this many inserted and removed lines, or this long, the comparison gives up (a whole file replaced, a 5 MB file
 * rewritten): Myers' algorithm grows with the length of the edit and runs on the window's thread.
 */
export const MAX_EDIT_LENGTH = 5_000;
export const MAX_COMPARE_MS = 1_000;

export type Comparison =
  | { kind: "same" }
  | { kind: "diff"; lines: string[] }
  /** Too many differences to compare (over MAX_EDIT_LENGTH or MAX_COMPARE_MS). */
  | { kind: "tooLarge" };

/**
 * The unified diff of `disk` against `mine`: each hunk's header (`@@ -a,b +c,d @@`) and its lines. Line breaks are
 * compared without a trailing `\r`, so a CRLF file is compared by its text, and the `\r` never shows.
 */
export function comparison(disk: string, mine: string): Comparison {
  if (disk === mine) return { kind: "same" };
  const patch = structuredPatch("disk", "mine", disk, mine, undefined, undefined, {
    context: CONTEXT,
    stripTrailingCr: true,
    maxEditLength: MAX_EDIT_LENGTH,
    timeout: MAX_COMPARE_MS,
  });
  if (patch === undefined) return { kind: "tooLarge" };
  if (patch.hunks.length === 0) return { kind: "same" };
  const lines: string[] = [];
  // An empty side starts at the line before it (`-0,0`), as in Git's and `formatPatch`'s headers.
  const start = (at: number, count: number) => (count === 0 ? at - 1 : at);
  for (const h of patch.hunks) {
    lines.push(
      `@@ -${start(h.oldStart, h.oldLines)},${h.oldLines} +${start(h.newStart, h.newLines)},${h.newLines} @@`,
    );
    lines.push(...h.lines);
  }
  return { kind: "diff", lines };
}
