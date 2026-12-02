// The comparison of a document with the file on disk (T-INV-65, DOC-17): shown in place of the document, from the
// conflict banner's "Compare", the tab menu's "Compare with disk", and after a draft is restored over a file that
// changed since. Removed lines are the disk's, added lines the tab's; a line opens the tab's text there.
import { useMemo } from "react";
import { DiffLines, cutNote, MAX_DIFF_LINES } from "./DiffView";
import { comparison } from "./compare";

export interface CompareViewProps {
  title: string;
  /** The file on disk (a conflict's disk version, else what the tab was read or saved as). */
  disk: string;
  /** The tab's text. */
  mine: string;
  /** Whether the disk version is a conflict's (it changed on disk since the tab read it). */
  conflict: boolean;
  /** Opens the tab's text at a line (1-based), ending the comparison. */
  onOpenLine(line: number): void;
  onClose(): void;
}

export function CompareView({
  title,
  disk,
  mine,
  conflict,
  onOpenLine,
  onClose,
}: CompareViewProps) {
  const result = useMemo(() => comparison(disk, mine), [disk, mine]);
  const lines = result.kind === "diff" ? result.lines : [];
  return (
    <div className="diff compare" role="region" aria-label={`Comparison of ${title}`}>
      <div className="documents__format compare__bar">
        <span className="documents__format-note">
          {conflict ? "The file on disk now" : "The file on disk"} (−) against your unsaved version
          (+).
        </span>
        <button type="button" onClick={onClose}>
          Close comparison
        </button>
      </div>
      {result.kind === "tooLarge" ? (
        <p className="documents__note" role="status">
          Too many differences to compare here. Save as… keeps your version in another file, to
          compare the two with Git or another tool.
        </p>
      ) : (
        <>
          {lines.length > MAX_DIFF_LINES && (
            <p className="documents__note">{cutNote(lines.length)}</p>
          )}
          <DiffLines
            lines={lines}
            label={`Differences between ${title} on disk and your version`}
            empty="No differences: your text is the same as the file on disk."
            onOpenLine={onOpenLine}
          />
        </>
      )}
    </div>
  );
}
