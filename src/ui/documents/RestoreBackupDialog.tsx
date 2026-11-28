// "Restore backup…" (REQ-DOC-25, AC-M4-24, T-M4-16): the backups Kodare made of a file before each save, newest
// first, with time and size; the chosen one is loaded into the tab as unsaved changes (Save writes it, and backs up
// what it replaces). The backend keeps them in a private folder under /tmp (fs/backup.rs).
import { useEffect, useId, useState } from "react";
import type { Ipc } from "../../ipc/commands";
import { toIpcError } from "../../ipc/errors";
import type { BackupInfo, RootKind } from "../../ipc/types";
import { rootArg } from "../../state/documents";
import { Dialog } from "../Dialog";

type Listing =
  | { status: "loading" }
  | { status: "loaded"; list: BackupInfo[] }
  | { status: "error"; message: string };

export const formatSize = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function RestoreBackupDialog({
  projectId,
  path,
  root = "project",
  title,
  dirty = false,
  ipc,
  onRestore,
  onClose,
}: {
  projectId: string;
  path: string;
  /** The root `path` is relative to: a file of the AI workspace outside the project has its own backups (T-M5-02). */
  root?: RootKind;
  title: string;
  /** The tab has unsaved changes: the restored version replaces them (F-T-M4-16-03). */
  dirty?: boolean;
  ipc: Pick<Ipc, "fsBackups" | "fsBackupRead">;
  /** The chosen backup's text; the dialog closes after it. */
  onRestore(text: string): void;
  onClose(): void;
}) {
  const titleId = useId();
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    ipc.fsBackups(projectId, path, ...rootArg(root)).then(
      (list) => {
        if (!live) return;
        setListing({ status: "loaded", list });
        setChosen(list[0]?.name ?? null);
      },
      (e: unknown) => live && setListing({ status: "error", message: toIpcError(e).message }),
    );
    return () => {
      live = false;
    };
  }, [ipc, projectId, path, root]);

  const restore = () => {
    if (!chosen || busy) return;
    setBusy(true);
    setFailed(null);
    ipc.fsBackupRead(projectId, path, chosen, ...rootArg(root)).then(
      (text) => {
        onRestore(text);
        onClose();
      },
      (e: unknown) => {
        setBusy(false);
        setFailed(`Could not read the backup: ${toIpcError(e).message}`);
      },
    );
  };

  const list = listing.status === "loaded" ? listing.list : [];
  return (
    <Dialog role="dialog" labelId={titleId} onEscape={onClose}>
      <p id={titleId} className="dialog__title">
        Restore a backup of {title}
      </p>
      {listing.status === "loading" && <p className="dialog__note">Loading the backups…</p>}
      {listing.status === "error" && (
        <p role="alert">Could not list the backups: {listing.message}</p>
      )}
      {listing.status === "loaded" && list.length === 0 && (
        <p>
          No backups of {title}. Kodare keeps the last 10 versions of a file, made before each save,
          until the computer restarts. They belong to the file&apos;s name: versions saved under an
          earlier name are not listed here.
        </p>
      )}
      {list.length > 0 && (
        <>
          <p>Choose the version to load. It opens as unsaved changes; Save writes it.</p>
          {dirty && (
            <p role="alert">
              {title} has unsaved changes. Restoring replaces them, and Undo cannot bring them back.
            </p>
          )}
          <div className="dialog__list" role="radiogroup" aria-label="Backups">
            {list.map((b) => (
              <label key={b.name} className="dialog__choice">
                <input
                  type="radio"
                  name={`${titleId}-backup`}
                  checked={chosen === b.name}
                  onChange={() => setChosen(b.name)}
                />
                {new Date(b.timeMs).toLocaleString()} — {formatSize(b.size)}
              </label>
            ))}
          </div>
        </>
      )}
      {failed && <p role="alert">{failed}</p>}
      <div className="dialog__buttons">
        <button type="button" disabled={!chosen || busy} onClick={restore}>
          {dirty ? "Replace unsaved changes" : "Restore"}
        </button>
        <button type="button" autoFocus onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
