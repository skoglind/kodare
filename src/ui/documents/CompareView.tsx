import { useMemo } from "react";
import { Button } from "../common/Button";
import { DiffLines, cutNote, MAX_DIFF_LINES } from "./DiffView";
import { comparison } from "./compare";

interface CompareViewProps {
  title: string;
  /** A conflict's disk version, else what the tab was read or saved as. */
  disk: string;
  mine: string;
  /** 1-based; ends the comparison. */
  onOpenLine(line: number): void;
  onClose(): void;
}

export function CompareView({ title, disk, mine, onOpenLine, onClose }: CompareViewProps) {
  const result = useMemo(() => comparison(disk, mine), [disk, mine]);
  const lines = result.kind === "diff" ? result.lines : [];
  return (
    <div
      className="diff compare"
      data-view-scrolls
      role="region"
      aria-label={`Comparison of ${title}`}
    >
      <div className="documents__format compare__bar">
        <span className="documents__format-note">− on disk, + yours</span>
        <Button onClick={onClose}>Close comparison</Button>
      </div>
      {result.kind === "tooLarge" ? (
        <p className="documents__note" role="status">
          Too many differences to show. Save yours as another file to compare them elsewhere.
        </p>
      ) : (
        <>
          {lines.length > MAX_DIFF_LINES && (
            <p className="documents__note">{cutNote(lines.length)}</p>
          )}
          <DiffLines
            lines={lines}
            label={`Differences between ${title} on disk and your version`}
            empty="No differences"
            onOpenLine={onOpenLine}
          />
        </>
      )}
    </div>
  );
}
