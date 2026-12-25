import { structuredPatch } from "diff";

const CONTEXT = 3;

/**
 * Myers' algorithm grows with the length of the edit and runs on the window's thread: past this
 * many changed lines, or this long, the comparison gives up.
 */
export const MAX_EDIT_LENGTH = 5_000;
const MAX_COMPARE_MS = 1_000;

export type Comparison =
  { kind: "same" } | { kind: "diff"; lines: string[] } | { kind: "tooLarge" };

/** Line breaks are compared without a trailing `\r`, so a CRLF file is compared by its text. */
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
  // An empty side starts at the line before it (`-0,0`), as in Git's headers.
  const start = (at: number, count: number) => (count === 0 ? at - 1 : at);
  for (const h of patch.hunks) {
    lines.push(
      `@@ -${start(h.oldStart, h.oldLines)},${h.oldLines} +${start(h.newStart, h.newLines)},${h.newLines} @@`,
    );
    lines.push(...h.lines);
  }
  return { kind: "diff", lines };
}
