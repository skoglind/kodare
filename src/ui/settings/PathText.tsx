// A long path in Settings (TASK-000112, DEC-000051): shortened in the middle so its start and its file name stay
// readable, the whole path in the tooltip, with Copy (the whole path) where the view can put text on the clipboard.
import { useState } from "react";
import { toIpcError } from "../../ipc/errors";
import { visible } from "../../widgets/git/visible";
import { useStatusNote } from "./statusNote";

/** At most `max` characters: the start and the end of `path` with "…" between; the end gets the larger half, so a
 * file name up to half of `max` stays whole. */
export function middleEllipsis(path: string, max = 48): string {
  if (path.length <= max) return path;
  const tail = Math.ceil((max - 1) / 2);
  return `${path.slice(0, max - 1 - tail)}…${path.slice(path.length - tail)}`;
}

export function PathText({
  path,
  copy,
  name,
  max,
}: {
  path: string;
  /** Puts a text on the clipboard; without it there is no Copy. */
  copy?(text: string): Promise<void>;
  /** What the path is, for Copy's accessible name ("Copy the path of …"). */
  name: string;
  max?: number;
}) {
  const [note, setNote] = useStatusNote<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const shown = visible(path);
  return (
    <span className="settings__path">
      <code className="settings__path-text" title={shown} data-path={shown}>
        {middleEllipsis(shown, max)}
      </code>
      {copy && (
        <button
          type="button"
          className="settings__path-copy"
          aria-label={`Copy the path of ${name}`}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setNote(null);
            copy(path)
              .then(
                () => setNote({ ok: true, text: "Path copied." }),
                (e: unknown) => setNote({ ok: false, text: toIpcError(e).message }),
              )
              .finally(() => setBusy(false));
          }}
        >
          Copy
        </button>
      )}
      {note && (
        <span
          className={`settings__status${note.ok ? "" : " settings__status--error"}`}
          role={note.ok ? "status" : "alert"}
        >
          {visible(note.text)}
        </span>
      )}
    </span>
  );
}
