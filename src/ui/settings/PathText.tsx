// Shortened in the middle, so the start and the file name stay readable; the whole path is in the
// tooltip.
import { visible } from "../../text/visible";

/**
 * At most `max` characters; the end gets the larger half, so a file name up to half of `max` stays
 * whole.
 */
function middleEllipsis(path: string, max = 48): string {
  if (path.length <= max) return path;
  const tail = Math.ceil((max - 1) / 2);
  return `${path.slice(0, max - 1 - tail)}…${path.slice(path.length - tail)}`;
}

export function PathText({ path }: { path: string }) {
  const shown = visible(path);
  return (
    <span className="settings__path">
      <code className="settings__path-text" title={shown} data-path={shown}>
        {middleEllipsis(shown)}
      </code>
    </span>
  );
}
